import { type AppDb, investments, people, recurringExpenses } from "@money/db";
import {
	CADENCES,
	coverageLadder,
	INVESTMENT_TYPES,
	ITEM_COLORS,
	isISODate,
	netIncomeOfTax,
	type RateMap,
	type RecurringExpense,
	toInr,
	wealthSummary,
} from "@money/shared";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
	investmentToInr,
	listCountedInvestments,
	listInvestments,
	toInvestment,
} from "../holdings";
import { protectedProcedure } from "../index";
import {
	type CardName,
	loadCardNames,
	readPaidWith,
	storePaidWith,
} from "../paid-with";
import { loadAfterTaxEnabled } from "../tax-profile";
import { loadHoldingTaxRate } from "../tax-rates";
import { captureCoverageSnapshot, loadCoverageHistory } from "./coverage";
import { loadRates } from "./currency";
import { freezeEstimates, paymentProcedures } from "./payments";

/**
 * The **Plan** router (ADR-0011 revised / ADR-0014/0015) — reads and writes the SQLite plan (investments +
 * recurring expenses) and computes the plan-driven coverage ladder. No DuckDB here; this is durable app
 * state, not statement actuals.
 */

type RecurringRow = typeof recurringExpenses.$inferSelect;

/** A copy with `amount` normalised to INR. */
export function recurringToInr(
	exp: RecurringExpense,
	rates: RateMap,
): RecurringExpense {
	return {
		...exp,
		currency: "INR",
		amount: toInr(exp.amount, exp.currency, rates),
	};
}

function toRecurring(r: RecurringRow, cards: CardName[]): RecurringExpense {
	return {
		id: String(r.id),
		name: r.name,
		category: r.category ?? undefined,
		amount: r.amount,
		cadence: r.cadence as RecurringExpense["cadence"],
		active: r.active,
		currency: r.currency,
		startDate: r.startDate ?? undefined,
		endDate: r.endDate ?? undefined,
		source: (r.source as RecurringExpense["source"]) ?? undefined,
		...readPaidWith(r, cards),
		remind: r.remind,
		notes: r.notes ?? undefined,
		color: r.color ?? undefined,
	};
}

async function loadRecurring(
	appDb: AppDb,
	id: number,
): Promise<RecurringExpense | null> {
	const [[row], cards] = await Promise.all([
		appDb.select().from(recurringExpenses).where(eq(recurringExpenses.id, id)),
		loadCardNames(appDb),
	]);
	return row ? toRecurring(row, cards) : null;
}

export async function listRecurring(appDb: AppDb): Promise<RecurringExpense[]> {
	const [rows, cards] = await Promise.all([
		appDb.select().from(recurringExpenses),
		loadCardNames(appDb),
	]);
	return rows.map((r) => toRecurring(r, cards));
}

// ── input schemas ──────────────────────────────────────────────────────────────────────────────────
/**
 * A plan date: a real day as `YYYY-MM-DD`, the one stored form (the web shows it as DD-MM-YYYY). An empty
 * string clears it, stored as null. Anything else is refused, so no other format can reach the table.
 */
const planDate = z
	.string()
	.regex(/^(\d{4}-\d{2}-\d{2})?$/, "expected YYYY-MM-DD")
	.refine(
		(s) => s === "" || isISODate(s),
		'expected a real date as YYYY-MM-DD, or "" to clear it',
	)
	.transform((s) => (s === "" ? null : s));

/** Free text under an item's name; "" or null clears it. */
const notesField = z
	.string()
	.trim()
	.max(120)
	.nullable()
	.transform((s) => s || null)
	.optional();

/** A picked identity colour, one of the app's keys; null clears it back to the one dealt from the name. */
const colorField = z.enum(ITEM_COLORS).nullable().optional();

const investmentInput = z.object({
	name: z.string().min(1),
	type: z.enum(INVESTMENT_TYPES),
	incomeClass: z.enum(["income", "growth"]),
	platform: z.string().optional(),
	group: z.string().optional(),
	payout: z.enum(["cash", "accrue"]).optional(),
	principal: z.number().nonnegative().optional(),
	annualRate: z.number().optional(),
	expectedMonthlyInterest: z.number().nonnegative().nullable().optional(),
	interestCadence: z.enum(CADENCES).optional(),
	principalCadence: z.enum(CADENCES).optional(),
	startDate: planDate.optional(),
	maturityDate: planDate.optional(),
	actionOnMaturity: z.enum(["reinvest", "withdraw", "auto_renew"]).optional(),
	currentValue: z.number().nonnegative().optional(),
	currency: z.string().optional(),
	status: z.enum(["active", "matured", "closed"]).optional(),
	isPassiveIncomeSource: z.boolean().optional(),
	active: z.boolean().optional(),
	// No defaults here: zod applies them to partial edits too, which would hand a holding back to the owner.
	ownerId: z.coerce.number().int().positive().nullable().optional(),
	taxFree: z.boolean().optional(),
	countsInPlan: z.boolean().optional(),
	notes: notesField,
	color: colorField,
});

/** A holding can only be put in the name of someone who is on the list. */
async function assertPerson(
	appDb: AppDb,
	ownerId: number | null | undefined,
): Promise<void> {
	if (ownerId == null) return;
	const [found] = await appDb
		.select({ id: people.id })
		.from(people)
		.where(eq(people.id, ownerId));
	if (!found) {
		throw new ORPCError("BAD_REQUEST", {
			message: `No person has the id ${ownerId}; see people_list, or add them first.`,
		});
	}
}

const recurringInput = z.object({
	name: z.string().min(1),
	category: z.string().optional(),
	amount: z.number(),
	currency: z.string().optional(),
	cadence: z.enum(["monthly", "quarterly", "half_yearly", "yearly"]),
	active: z.boolean().optional(),
	startDate: planDate.optional(),
	endDate: planDate.optional(),
	source: z.enum(["manual", "seeded"]).optional(),
	/** free text; "" or null clears it */
	paidWith: z
		.string()
		.trim()
		.max(80)
		.nullable()
		.transform((s) => s || null)
		.optional(),
	remind: z.boolean().optional(),
	notes: notesField,
	color: colorField,
});

// The monthly default belongs to *adding* an expense only. Zod applies `.default()` even under
// `.partial()`, so keeping it on the shared schema made a partial edit silently reset the cadence.
const newRecurringInput = recurringInput.extend({
	cadence: recurringInput.shape.cadence.default("monthly"),
});

const idInput = z.object({ id: z.coerce.number().int().positive() });

// ── MCP tool descriptions ──────────────────────────────────────────────────────────────────────────
const INVESTMENT_FIELDS = [
	"Fields:",
	"`name` (text, what the owner calls the holding);",
	"`type` (bond | p2p | fd | ncd | savings | equity | mutual_fund | gold | other);",
	"`incomeClass` (income = pays out interest or coupons, growth = only appreciates);",
	"`platform` (where it is held, e.g. a broker or bank) and `group` (a heading holdings are rolled up under);",
	"`payout` (cash = interest lands in the bank account, accrue = it compounds or is paid at maturity);",
	"`principal` (amount originally invested);",
	"`currentValue` (what the holding is worth today — not the amount invested);",
	"`annualRate` (expected annual return as a pre-tax fraction: 0.1175 = 11.75%);",
	"`expectedMonthlyInterest` (interest expected per month, overriding the rate-based figure; `null` clears it. When it is null the app falls back: coverage and wealth use annualRate × (currentValue, or principal if there is no currentValue) ÷ 12; the Reconcile view's expected interest uses principal × annualRate ÷ 12.);",
	"`interestCadence` / `principalCadence` (how often interest / principal is paid: daily | weekly | monthly | quarterly | half_yearly | yearly | maturity | none);",
	"`startDate` / `maturityDate` (a real date as YYYY-MM-DD; an empty string clears it);",
	"`actionOnMaturity` (reinvest | withdraw | auto_renew);",
	"`currency` (ISO 4217 code, default INR; principal, currentValue and expectedMonthlyInterest are amounts in this currency);",
	"`status` (active | matured | closed);",
	"`isPassiveIncomeSource` (true if its income counts toward covering monthly expenses);",
	"`active` (false hides it from the plan without deleting it);",
	"`ownerId` (whose name it is in, as a person's id from people_list; null = the owner's own);",
	"`taxFree` (true when its income is exempt from tax, e.g. PPF);",
	"`countsInPlan` (default true; false = it is that other person's own money, kept only to plan their tax and left out of the owner's net worth, wealth and coverage);",
	"`notes` (a short line shown under the name, max 120 characters; empty or null clears it);",
	"`color` (the colour it is shown in: clay | amber | olive | sage | teal | sky | indigo | plum | rose | stone; null clears it back to the colour dealt from the name).",
].join(" ");

const RECURRING_FIELDS = [
	"Fields:",
	"`name` (text, what the expense is);",
	"`category` (free-text spending category);",
	"`amount` (amount paid each period, in the expense's `currency`);",
	"`currency` (ISO 4217 code, default INR);",
	"`cadence` (how often it is paid: monthly | quarterly | half_yearly | yearly; default monthly);",
	"`startDate` / `endDate` (a real date as YYYY-MM-DD; an empty string clears it; the expense only counts between them);",
	"`active` (false stops it counting without deleting it);",
	"`source` (manual | seeded);",
	'`paidWith` (what it is paid with, free text as the owner writes it, such as "UPI AutoPay" or "Auto-debit"; when it is exactly one of the owner\'s card names it is linked to that card, and `paidCardId` is returned with it, read-only; empty or null clears it);',
	"`remind` (boolean; false = never send reminders for this expense; default true);",
	"`notes` (a short line shown under the name, such as the plan or tier, max 120 characters; empty or null clears it);",
	"`color` (the colour it is shown in: clay | amber | olive | sage | teal | sky | indigo | plum | rose | stone; null clears it back to the colour dealt from the name).",
].join(" ");

/** Today as YYYY-MM-DD (server clock) — drives auto-expiry of matured holdings. */
/** Today on the server clock, `YYYY-MM-DD` — the reference date every plan/expiry compute is drawn against. */
export function todayISO(): string {
	return new Date().toISOString().slice(0, 10);
}

export const planRouter = {
	/** Three nested coverage tiers: cash-in-hand ⊆ fixed-income ⊆ total return (ADR-0015). INR aggregates. */
	ladder: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"The owner's headline KPI: how much of their monthly expenses is covered by passive income, in three nested tiers computed from the plan (holdings and recurring expenses, not bank statements; holdings with countsInPlan false are left out). Takes no input. Returns `expenses` (total monthly recurring expenses, INR) and three tiers `cash`, `fixed`, `total`, each `{ income, ratio }`: `income` is monthly INR and `ratio` is income ÷ expenses (1 = fully covered, null when there are no expenses). `cash` = interest actually deposited to the bank (income holdings with payout cash); `fixed` = every income-class holding's expected return (cash + accruing); `total` = every holding's expected return including growth holdings. Foreign-currency amounts are converted to INR. When the owner's after-tax switch is on, income-holding returns are netted by tax: nothing for a taxFree holding, the owner's marginal rate for the owner's, and for one in another person's name the rate that person really pays. Side effect: it also saves this month's snapshot for the coverage history.",
			},
		})
		.handler(async ({ context }) => {
			const [invs, recs, rates, afterTax, rateOf] = await Promise.all([
				listCountedInvestments(context.appDb),
				listRecurring(context.appDb),
				loadRates(context.controlDb),
				loadAfterTaxEnabled(context.appDb),
				loadHoldingTaxRate(context),
			]);
			const inrInvestments = invs.map((i) => investmentToInr(i, rates));
			const inrRecurring = recs.map((r) => recurringToInr(r, rates));

			// Record this month's plan so the KPI's "trending up" half has something to draw. Stored pre-tax so
			// the after-tax toggle stays a read-time concern. Opportunistic: a snapshot failure must never take
			// down the headline KPI, so it is logged and swallowed rather than propagated.
			try {
				await captureCoverageSnapshot(context.appDb, {
					investments: inrInvestments,
					recurring: inrRecurring,
				});
			} catch (e) {
				console.error("[coverage] snapshot failed:", e);
			}

			return coverageLadder({
				investments: afterTax
					? inrInvestments.map((i) => netIncomeOfTax(i, rateOf(i)))
					: inrInvestments,
				recurring: inrRecurring,
				today: todayISO(),
			});
		}),

	/**
	 * The KPI over time — every captured month replayed through the current ladder. Empty until the first
	 * snapshot lands; there is no backfill, because the plan never stored history to reconstruct from.
	 */
	coverageHistory: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"The KPI over time: one entry per month for which a plan snapshot was captured, each replayed through the current coverage ladder (same cash / fixed / total tiers as the ladder tool, ratios are income ÷ expenses). Takes no input. Empty until the first snapshot exists; there is no backfill, so history only starts from when the app first recorded a month. Honours the owner's after-tax switch.",
			},
		})
		.handler(async ({ context }) => {
			const [afterTax, rateOf, current] = await Promise.all([
				loadAfterTaxEnabled(context.appDb),
				loadHoldingTaxRate(context),
				listInvestments(context.appDb),
			]);
			return loadCoverageHistory(context.appDb, {
				afterTax,
				rateOf,
				current,
				today: todayISO(),
			});
		}),

	/** Portfolio rollup: total wealth, grouped holdings + weighted rate, avg/required ROI, years-left. */
	wealth: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"Portfolio rollup of the owner's plan in INR: total wealth (sum of each holding's `currentValue`, today's value, not the amount invested; holdings with countsInPlan false are left out), holdings rolled up by `group` (standalone holdings alone), each with value, share of wealth, a value-weighted pre-tax `rate`, expected `monthly` return and its member holdings, sorted by value; `annualReturn` (INR per year); `avgRoi` (portfolio return as a fraction of total value); `requiredRoi` (the return needed to cover all expenses, as a fraction); `monthlyExpenses` (INR); and `maturedValue` (principal sitting in matured holdings awaiting redeployment). Takes no input. Every rate returned is a pre-tax fraction (0.1175 = 11.75%) exactly as the owner entered it; only the rupee return figures are netted by tax when the owner's after-tax switch is on. Foreign-currency holdings are converted to INR.",
			},
		})
		.handler(async ({ context }) => {
			const [invs, recs, rates, afterTax, rateOf] = await Promise.all([
				listCountedInvestments(context.appDb),
				listRecurring(context.appDb),
				loadRates(context.controlDb),
				loadAfterTaxEnabled(context.appDb),
				loadHoldingTaxRate(context),
			]);
			// Holdings go in gross; the summary nets only the ₹ returns, so every rate it hands back is the
			// pre-tax one the owner entered — never a netted figure an editor could save back as pre-tax.
			return wealthSummary({
				investments: invs.map((i) => investmentToInr(i, rates)),
				recurring: recs.map((r) => recurringToInr(r, rates)),
				today: todayISO(),
				taxRate: afterTax ? rateOf : 0,
			});
		}),

	investments: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"List every holding (investment) in the owner's plan, including inactive and matured ones. Takes no input. Each holding has: `id` (string; pass it as a number to the edit and delete tools), `name`, `type`, `incomeClass` (income | growth), `valuationSource`, `isPassiveIncomeSource`, `active`, `platform`, `group`, `payout` (cash | accrue), `principal` (amount originally invested), `currentValue` (worth today, not the amount invested), `annualRate` (pre-tax fraction, 0.1175 = 11.75%), `expectedMonthlyInterest` (interest expected per month; when set it overrides the rate-based figure, and when absent the app falls back: coverage and wealth use annualRate × (currentValue, or principal if there is no currentValue) ÷ 12; the Reconcile view's expected interest uses principal × annualRate ÷ 12), `interestCadence`, `principalCadence`, `startDate`, `maturityDate` (YYYY-MM-DD), `actionOnMaturity`, `status` (active | matured | closed), `currency`, `notes` (a line shown under the name) `color` (its picked display colour, absent when dealt from the name), `ownerId` (whose name it is in, a person's id from people_list; absent = the owner's own), `taxFree` (its income is exempt from tax) and `countsInPlan` (false = someone else's own money: it is left out of net worth, wealth and coverage, so never add it to the owner's totals); money amounts are in that `currency` (INR unless stated). Absent fields are omitted.",
			},
		})
		.handler(({ context }) => listInvestments(context.appDb)),
	recurring: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"List every recurring expense in the owner's plan — the committed outflows passive income has to cover — including inactive ones. Takes no input. Each has `id` (string; pass it as a number to the edit and delete tools), `name`, `category`, `amount` (paid each period, in the expense's `currency`, INR unless stated), `cadence` (monthly | quarterly | half_yearly | yearly), `active`, `currency`, `startDate` / `endDate` (YYYY-MM-DD), `source` (manual | seeded), `paidWith` (what it is paid with: a card's name, \"UPI AutoPay\"…), `paidCardId` (that card's id in cards_list, when it is one of the owner's cards), `remind` (boolean; false = no reminders for this expense; default true), `notes` (a line shown under the name) and `color` (its picked display colour, absent when dealt from the name). To compare expenses, divide by the cadence: a quarterly amount is a third of its monthly cost.",
			},
		})
		.handler(({ context }) => listRecurring(context.appDb)),

	addInvestment: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "investments",
				operation: "insert",
				description: `Add a holding (investment) to the owner's plan. Returns the new holding with its id. ${INVESTMENT_FIELDS} Required: name, type, incomeClass.`,
			},
		})
		.input(investmentInput)
		.handler(async ({ context, input }) => {
			await assertPerson(context.appDb, input.ownerId);
			const [row] = await context.appDb
				.insert(investments)
				.values(input)
				.returning();
			if (!row) throw new Error("insert failed");
			return toInvestment(row);
		}),
	updateInvestment: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "investments",
				operation: "update",
				description: `Edit one holding (investment) in the owner's plan; only the fields given change. Input: \`id\` (whole number, the holding's id) plus any of the fields below. ${INVESTMENT_FIELDS} Returns the updated holding, or null if no holding has that id. Undoable via the change log.`,
			},
		})
		.input(investmentInput.partial().merge(idInput))
		.handler(async ({ context, input }) => {
			const { id, ...rest } = input;
			if (rest.ownerId != null) {
				const [now] = await context.appDb
					.select({ ownerId: investments.ownerId })
					.from(investments)
					.where(eq(investments.id, id));
				// Saving a holding as it stands is fine even when its person has since been removed.
				if (now?.ownerId !== rest.ownerId)
					await assertPerson(context.appDb, rest.ownerId);
			}
			const [row] = await context.appDb
				.update(investments)
				.set(rest)
				.where(eq(investments.id, id))
				.returning();
			return row ? toInvestment(row) : null;
		}),
	deleteInvestment: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "investments",
				operation: "delete",
				description:
					"Delete one holding (investment) from the owner's plan. Input: `id` (whole number, the holding's id). To keep it but stop counting it, set `active` to false with the edit tool instead. Undoable via the change log.",
			},
		})
		.input(idInput)
		.handler(async ({ context, input }) => {
			await context.appDb
				.delete(investments)
				.where(eq(investments.id, input.id));
			return { ok: true };
		}),

	addRecurring: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "recurring_expenses",
				operation: "insert",
				description: `Add a recurring expense — a committed outflow the passive income has to cover — to the owner's plan. Returns the new expense with its id. ${RECURRING_FIELDS} Required: name, amount.`,
			},
		})
		.input(newRecurringInput)
		.handler(async ({ context, input }) => {
			const cards = await loadCardNames(context.appDb);
			const [row] = await context.appDb
				.insert(recurringExpenses)
				.values({
					...input,
					...(input.paidWith !== undefined &&
						storePaidWith(input.paidWith, cards, null)),
				})
				.returning();
			if (!row) throw new Error("insert failed");
			return toRecurring(row, cards);
		}),
	updateRecurring: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "recurring_expenses",
				operation: "update",
				description: `Edit one recurring expense in the owner's plan; only the fields given change. Input: \`id\` (whole number, the expense's id) plus any of the fields below. ${RECURRING_FIELDS} Returns the updated expense, or null if no expense has that id. Undoable via the change log.`,
			},
		})
		.input(recurringInput.partial().merge(idInput))
		.handler(async ({ context, input }) => {
			const { id, ...rest } = input;
			const [[currentRow], cards] = await Promise.all([
				context.appDb
					.select()
					.from(recurringExpenses)
					.where(eq(recurringExpenses.id, id)),
				loadCardNames(context.appDb),
			]);
			const update = context.appDb
				.update(recurringExpenses)
				.set({
					...rest,
					...(rest.paidWith !== undefined &&
						storePaidWith(
							rest.paidWith,
							cards,
							currentRow?.paidCardId ?? null,
						)),
				})
				.where(eq(recurringExpenses.id, id))
				.returning();

			// A new price applies from now on. Payments that fell due since the expense was added and were never
			// written down are drawn from the schedule at the current price, so before it changes they're stored
			// at that price; otherwise last year's renewal would silently re-price to this year's.
			const repriced =
				currentRow != null &&
				((rest.amount !== undefined && rest.amount !== currentRow.amount) ||
					(rest.currency !== undefined &&
						rest.currency !== currentRow.currency));
			const freeze = repriced
				? await freezeEstimates(
						context.appDb,
						toRecurring(currentRow, cards),
						todayISO(),
						await loadRates(context.controlDb),
						currentRow.createdAt.toISOString().slice(0, 10),
					)
				: [];
			// One batch, one transaction. The frozen rows carry their amounts already, so order doesn't matter.
			const [rows] = await context.appDb.batch([update, ...freeze]);
			const [row] = rows;
			return row ? toRecurring(row, cards) : null;
		}),
	deleteRecurring: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "recurring_expenses",
				operation: "delete",
				description:
					"Delete one recurring expense from the owner's plan. Input: `id` (whole number, the expense's id). Its written-down payments are kept, in case the delete is undone. To keep it but stop counting it, set `active` to false with the edit tool instead. Undoable via the change log.",
			},
		})
		.input(idInput)
		.handler(async ({ context, input }) => {
			// Its payments stay: the delete is undoable, and an undo brings the expense back with the same id.
			await context.appDb
				.delete(recurringExpenses)
				.where(eq(recurringExpenses.id, input.id));
			return { ok: true };
		}),

	...paymentProcedures({ loadExpense: loadRecurring, today: todayISO }),
};
