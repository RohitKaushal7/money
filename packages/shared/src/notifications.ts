import { toISODate } from "./dates";
import { isCounted } from "./people";
import { daysUntil, nextPayment } from "./schedule";
import { aboutRupees } from "./tax-official";
import type { Investment, RecurringExpense } from "./types";

/**
 * Reminder kinds: which things the app can nudge the owner about, and the pure rules deciding when each
 * one is open. No I/O — the API engine feeds in plan data and "today" (IST) and gets reminders back.
 *
 * Two lifecycles. `date` kinds count down to a calendar date (a charge, an end, a maturity) and are keyed
 * by that date, so the next cycle is a new reminder. `fix` kinds stay open until the owner fixes the
 * underlying data and are keyed by the stale value, so fixing it and letting it go stale again re-fires.
 */

export const NOTIFICATION_KINDS = [
	"subscription_due",
	"subscription_ending",
	"holding_maturing",
	"holding_value_stale",
	"statement_import_due",
	"card_bill_due",
	"card_fee_due",
	"tax_advance_due",
	"tax_gains_check",
	"tax_form_121",
	"tax_filing_due",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface KindSpec {
	kind: NotificationKind;
	lifecycle: "date" | "fix";
	/** null = the dates are fixed by law, so there is nothing to set */
	defaultDays: number | null;
	/** `before` = N days ahead of a date; `after` = N days past a date */
	direction: "before" | "after";
	label: string;
	explain: string;
}

export const KIND_SPECS: Record<NotificationKind, KindSpec> = {
	subscription_due: {
		kind: "subscription_due",
		lifecycle: "date",
		defaultDays: 1,
		direction: "before",
		label: "Subscription charges",
		explain: "A recurring expense is about to take money.",
	},
	subscription_ending: {
		kind: "subscription_ending",
		lifecycle: "date",
		defaultDays: 7,
		direction: "before",
		label: "Subscription ending",
		explain: "A recurring expense reaches its end date soon.",
	},
	holding_maturing: {
		kind: "holding_maturing",
		lifecycle: "fix",
		defaultDays: 7,
		direction: "before",
		label: "Holding maturing",
		explain:
			"A holding is about to mature, or matured and still needs updating.",
	},
	holding_value_stale: {
		kind: "holding_value_stale",
		lifecycle: "fix",
		defaultDays: 30,
		direction: "after",
		label: "Holding value out of date",
		explain: "A manually valued holding has not been updated for a while.",
	},
	statement_import_due: {
		kind: "statement_import_due",
		lifecycle: "fix",
		defaultDays: 35,
		direction: "after",
		label: "Statement import",
		explain: "The newest imported transaction is getting old.",
	},
	card_bill_due: {
		kind: "card_bill_due",
		lifecycle: "date",
		defaultDays: 3,
		direction: "before",
		label: "Card bill due",
		explain: "A card's bill is due soon.",
	},
	card_fee_due: {
		kind: "card_fee_due",
		lifecycle: "date",
		defaultDays: 30,
		direction: "before",
		label: "Card fee coming up",
		explain: "A card is about to renew and charge its yearly fee.",
	},
	tax_advance_due: {
		kind: "tax_advance_due",
		lifecycle: "date",
		defaultDays: null,
		direction: "before",
		label: "Advance tax",
		explain: "On 1 and 10 March, when ₹10,000 or more is still to pay.",
	},
	tax_gains_check: {
		kind: "tax_gains_check",
		lifecycle: "date",
		defaultDays: null,
		direction: "before",
		label: "Tax-free gains",
		explain: "On 5 March, to use the year's limit on share and fund gains.",
	},
	tax_form_121: {
		kind: "tax_form_121",
		lifecycle: "date",
		defaultDays: null,
		direction: "before",
		label: "Form 121",
		explain: "On 1 April, for each person whose TDS it can stop.",
	},
	tax_filing_due: {
		kind: "tax_filing_due",
		lifecycle: "date",
		defaultDays: null,
		direction: "before",
		label: "Filing your return",
		explain: "On 1 and 24 July, until the year's return is imported.",
	},
};

export type KindPrefs = Partial<
	Record<NotificationKind, { enabled?: boolean; days?: number | null }>
>;

function clampDays(n: number): number {
	return Math.min(365, Math.max(0, Math.round(n)));
}

/** Fill defaults and clamp overrides: every kind on, `days` an integer in 0–365. */
export function resolvePrefs(
	p: KindPrefs,
): Record<NotificationKind, { enabled: boolean; days: number }> {
	const out = {} as Record<
		NotificationKind,
		{ enabled: boolean; days: number }
	>;
	for (const kind of NOTIFICATION_KINDS) {
		const o = p[kind];
		const { defaultDays } = KIND_SPECS[kind];
		out[kind] = {
			enabled: o?.enabled ?? true,
			days:
				defaultDays === null
					? 0
					: o?.days != null && Number.isFinite(o.days)
						? clampDays(o.days)
						: defaultDays,
		};
	}
	return out;
}

export interface Reminder {
	kind: NotificationKind;
	key: string;
	lifecycle: "date" | "fix";
	title: string;
	detail?: string;
	amountLabel?: string;
	dueDate?: string;
	url: string;
}

/** A card with something to remind about; what isn't set has nothing to say. */
export interface ReminderCard {
	id: string;
	name: string;
	billDue?: string;
	fee?: { amount: number; renewsOn: string; waiver?: string };
}

/** What the tax dates have to say; a part that has nothing to remind about is left out. */
export interface ReminderTax {
	/** `aisTo`: how far this year's AIS goes, null without one; `aisMade`: when it was downloaded */
	advance?: {
		fy: string;
		left: number;
		aisTo: string | null;
		aisMade: string | null;
	};
	/** `exempt`: the year's tax-free limit on long-term share gains */
	gains?: { fy: string; exempt: number };
	/** people whose TDS the form can stop, and what cuts it */
	form121?: { personId: string; name: string; holdings: string[] }[];
	/**
	 * `left`: negative = a refund, null = can't be worked out; `aisReady`: an AIS with the whole year is imported;
	 * `leavesOut`: people whose holdings are taxed as the owner's and may not be in it
	 */
	filing?: {
		fy: string;
		left: number | null;
		aisReady: boolean;
		leavesOut: string[];
	};
}

export interface ReminderInputs {
	/** IST YYYY-MM-DD */
	today: string;
	recurring: RecurringExpense[];
	/** `ownerName`: whose name it is in, when that isn't the app's owner */
	investments: (Investment & { lastValuedOn?: string; ownerName?: string })[];
	/** null = no analytics */
	newestTxnDate: string | null;
	cards: ReminderCard[];
	tax?: ReminderTax;
}

const STALE_TYPES = new Set(["equity", "mutual_fund", "gold", "other"]);
const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/** `2026-11-29` → `29 Nov` */
function shortDate(iso: string): string {
	const [, m, d] = iso.split("-").map(Number);
	return `${d} ${MONTHS[(m ?? 1) - 1]}`;
}

export function formatAmount(amount: number, currency: string): string {
	try {
		return new Intl.NumberFormat("en-IN", {
			style: "currency",
			currency,
			maximumFractionDigits: 0,
		}).format(amount);
	} catch {
		// An unparseable currency code must never take a whole reminder run down with it.
		return `${Math.round(amount)} ${currency}`.trim();
	}
}

/** "today", "tomorrow", "in 5 days" */
function inDays(n: number): string {
	return n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
}

function plural(n: number): string {
	return `${n} day${n === 1 ? "" : "s"}`;
}

/** Whether a recurring expense can ever produce a reminder: not muted, has money, has a schedule. */
export function hasScheduledReminder(
	exp: RecurringExpense,
	today: string,
): boolean {
	if (exp.remind === false || !(exp.amount > 0)) return false;
	if (nextPayment(exp, today) != null) return true;
	// an end date alone still drives the "ending" reminder
	const end = toISODate(exp.endDate);
	return end != null && end >= today;
}

/**
 * Which tax reminders today falls to. 1 and 2 are the first word and the last call: separate reminders, so
 * dismissing the first doesn't silence the second.
 */
export function taxWindows(today: string): {
	advance: 1 | 2 | null;
	gains: boolean;
	form121: boolean;
	filing: 1 | 2 | null;
} {
	const [, m, d] = today.split("-").map(Number) as [number, number, number];
	return {
		advance: m !== 3 ? null : d < 10 ? 1 : 2,
		gains: m === 3 && d >= 5,
		form121: m === 4,
		filing: m !== 7 ? null : d < 24 ? 1 : 2,
	};
}

/** Below this much left for the year, no advance tax is due. */
const ADVANCE_TAX_FROM = 10_000;

/** "A, B, C", or the first three and how many more */
function nameUpToThree(names: string[]): string {
	const more = names.length - 3;
	return more > 0
		? `${names.slice(0, 3).join(", ")} and ${more} more`
		: names.join(", ");
}

/** What is left on filing, as the estimate it is. */
function leftToFile(left: number): string {
	const about = aboutRupees(left);
	if (about === 0) return "nothing left to pay";
	const amount = formatAmount(Math.abs(about), "INR");
	return about > 0
		? `about ${amount} left to pay`
		: `about ${amount} should come back`;
}

/**
 * Whether an AIS has the quarter to December, the last one out before 15 March. Its returns are in by mid-February,
 * so a file made since then that has any of the quarter has it all, though nothing may have been paid on the 31st.
 */
function hasDecemberQuarter(
	aisTo: string,
	aisMade: string | null,
	year: number,
): boolean {
	return (
		aisTo >= `${year - 1}-12-31` ||
		(aisTo >= `${year - 1}-10-01` && (aisMade ?? "") >= `${year}-02-15`)
	);
}

function taxReminders(today: string, tax: ReminderTax): Reminder[] {
	const open = taxWindows(today);
	const year = today.slice(0, 4);
	const out: Reminder[] = [];
	const { advance, gains, form121, filing } = tax;

	if (open.advance && advance && advance.left >= ADVANCE_TAX_FROM) {
		const due = `${year}-03-15`;
		out.push({
			kind: "tax_advance_due",
			key: `tax_advance_due:${advance.fy}:${open.advance}`,
			lifecycle: "date",
			title:
				today > due
					? "Advance tax was due on 15 March"
					: "Advance tax is due by 15 March",
			detail:
				advance.aisTo === null
					? "Import your AIS to see what's already deducted."
					: hasDecemberQuarter(advance.aisTo, advance.aisMade, Number(year))
						? undefined
						: `Your AIS stops at ${shortDate(advance.aisTo)}. Import a newer one first.`,
			amountLabel: formatAmount(advance.left, "INR"),
			dueDate: due,
			url: "/tax",
		});
	}
	if (open.gains && gains)
		out.push({
			kind: "tax_gains_check",
			key: `tax_gains_check:${gains.fy}`,
			lifecycle: "date",
			title: "Check your share and fund gains before 31 March",
			detail: `Up to ₹${gains.exempt / 1e5} lakh of long-term gains is tax-free each year, and what's unused is lost.`,
			dueDate: `${year}-03-31`,
			url: "/tax?tab=regime",
		});
	if (open.form121)
		for (const p of form121 ?? [])
			out.push({
				kind: "tax_form_121",
				key: `tax_form_121:${p.personId}:${year}`,
				lifecycle: "date",
				title: `Give Form 121 for ${p.name}`,
				detail: `${nameUpToThree(p.holdings)}. It stops TDS for the new year.`,
				dueDate: `${year}-04-30`,
				url: `/tax?tab=holdings&who=${p.personId}`,
			});
	if (open.filing && filing) {
		const { leavesOut } = filing;
		out.push({
			kind: "tax_filing_due",
			key: `tax_filing_due:${filing.fy}:${open.filing}`,
			lifecycle: "date",
			title: "File your return by 31 July",
			detail: !filing.aisReady
				? "Import the new AIS first."
				: filing.left !== null && leavesOut.length > 0
					? `May leave out what's in ${leavesOut.map((n) => `${n}'s`).join(" and ")} name${leavesOut.length > 1 ? "s" : ""}.`
					: undefined,
			amountLabel: filing.left === null ? undefined : leftToFile(filing.left),
			dueDate: `${year}-07-31`,
			url: `/tax?fy=${filing.fy}`,
		});
	}
	return out;
}

export function computeReminders(
	input: ReminderInputs,
	prefs: KindPrefs,
): Reminder[] {
	const { today } = input;
	const cfg = resolvePrefs(prefs);
	const out: Reminder[] = [];

	for (const e of input.recurring) {
		if (e.active === false || e.remind === false || !(e.amount > 0)) continue;
		const label = () => formatAmount(e.amount, e.currency || "INR");
		const url = `/plan?expense=${e.id}`;

		if (cfg.subscription_due.enabled) {
			const due = nextPayment(e, today);
			if (due) {
				const n = daysUntil(due, today);
				if (n >= 0 && n <= cfg.subscription_due.days) {
					out.push({
						kind: "subscription_due",
						key: `subscription_due:exp:${e.id}:${due}`,
						lifecycle: "date",
						title:
							n === 0
								? `${e.name} charges today`
								: n === 1
									? `${e.name} charges tomorrow`
									: `${e.name} charges in ${n} days`,
						detail: e.paidWith || undefined,
						amountLabel: label(),
						dueDate: due,
						url,
					});
				}
			}
		}

		const endDate = toISODate(e.endDate);
		if (cfg.subscription_ending.enabled && endDate) {
			const n = daysUntil(endDate, today);
			if (n >= 0 && n <= cfg.subscription_ending.days) {
				out.push({
					kind: "subscription_ending",
					key: `subscription_ending:exp:${e.id}:${endDate}`,
					lifecycle: "date",
					title:
						n === 0
							? `${e.name} ends today`
							: n === 1
								? `${e.name} ends tomorrow`
								: `${e.name} ends in ${n} days`,
					amountLabel: label(),
					dueDate: endDate,
					url,
				});
			}
		}
	}

	for (const h of input.investments) {
		// Plan lists only what counts; the rest is on the Tax page.
		const url = `/${isCounted(h) ? "plan" : "tax"}?holding=${h.id}`;
		const name = h.ownerName ? `${h.name} (${h.ownerName})` : h.name;
		const maturity = toISODate(h.maturityDate);

		if (
			cfg.holding_maturing.enabled &&
			maturity &&
			h.active !== false &&
			(h.status ?? "active") === "active"
		) {
			const n = daysUntil(maturity, today);
			const open =
				n <= cfg.holding_maturing.days &&
				n >= (h.actionOnMaturity === "auto_renew" ? 0 : -30);
			if (open) {
				const value = h.currentValue ?? h.principal;
				out.push({
					kind: "holding_maturing",
					key: `holding_maturing:inv:${h.id}:${maturity}`,
					lifecycle: "fix",
					title:
						n > 0
							? `${name} matures in ${plural(n)}`
							: `${name} matured on ${shortDate(maturity)} — update it`,
					amountLabel:
						value != null
							? formatAmount(value, h.currency || "INR")
							: undefined,
					dueDate: maturity,
					url,
				});
			}
		}

		if (
			cfg.holding_value_stale.enabled &&
			isCounted(h) &&
			h.lastValuedOn &&
			h.active !== false &&
			(h.status ?? "active") === "active" &&
			h.valuationSource === "manual" &&
			STALE_TYPES.has(h.type)
		) {
			const age = daysUntil(today, h.lastValuedOn);
			if (age > cfg.holding_value_stale.days) {
				out.push({
					kind: "holding_value_stale",
					key: `holding_value_stale:inv:${h.id}:${h.lastValuedOn}`,
					lifecycle: "fix",
					title: `Update ${name}'s value`,
					detail: `Last updated ${age} days ago`,
					url,
				});
			}
		}
	}

	for (const c of input.cards) {
		const url = `/cards?card=${c.id}`;
		const open = (kind: "card_bill_due" | "card_fee_due", date: string) => {
			const n = daysUntil(date, today);
			return cfg[kind].enabled && n >= 0 && n <= cfg[kind].days ? n : null;
		};
		// The app knows neither what the bill comes to nor whether it is paid, so it says only when.
		const bill = c.billDue && open("card_bill_due", c.billDue);
		if (typeof bill === "number")
			out.push({
				kind: "card_bill_due",
				key: `card_bill_due:card:${c.id}:${c.billDue}`,
				lifecycle: "date",
				title: `${c.name} bill is due ${inDays(bill)}`,
				dueDate: c.billDue,
				url,
			});
		const renews = c.fee && open("card_fee_due", c.fee.renewsOn);
		if (c.fee && typeof renews === "number")
			out.push({
				kind: "card_fee_due",
				key: `card_fee_due:card:${c.id}:${c.fee.renewsOn}`,
				lifecycle: "date",
				title: `${c.name} renews ${inDays(renews)}`,
				detail: c.fee.waiver && `Fee waiver: ${c.fee.waiver}`,
				amountLabel: formatAmount(c.fee.amount, "INR"),
				dueDate: c.fee.renewsOn,
				url,
			});
	}

	if (cfg.statement_import_due.enabled && input.newestTxnDate != null) {
		const age = daysUntil(today, input.newestTxnDate);
		if (age > cfg.statement_import_due.days) {
			out.push({
				kind: "statement_import_due",
				key: `statement_import_due:${input.newestTxnDate}`,
				lifecycle: "fix",
				title: "Import a new statement",
				detail: `Newest transaction is ${age} days old`,
				url: "/import",
			});
		}
	}

	if (input.tax)
		out.push(
			...taxReminders(today, input.tax).filter((r) => cfg[r.kind].enabled),
		);

	return out
		.map((r, i) => ({ r, i }))
		.sort((a, b) => {
			const x = a.r.dueDate;
			const y = b.r.dueDate;
			if (x === y) return a.i - b.i;
			if (x === undefined) return 1;
			if (y === undefined) return -1;
			return x < y ? -1 : 1;
		})
		.map((s) => s.r);
}

const IST_OFFSET_MS = 5.5 * 3_600_000;

/** Calendar date in Asia/Kolkata, `YYYY-MM-DD`. The server clock is UTC; IST is already tomorrow at 18:30Z. */
export function istToday(now: Date = new Date()): string {
	return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
		now,
	);
}

/** The next 09:00 Asia/Kolkata strictly after `now`. IST is fixed +05:30 with no DST. */
export function nextRunAt(now: Date): Date {
	const [y, m, d] = istToday(now).split("-").map(Number) as [
		number,
		number,
		number,
	];
	let at = Date.UTC(y, m - 1, d, 9) - IST_OFFSET_MS;
	if (at <= now.getTime()) at += 86_400_000;
	return new Date(at);
}
