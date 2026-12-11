import { type AppDb, recurringPayments } from "@money/db";
import {
	isISODate,
	type PaymentHistory,
	type PaymentStatus,
	paymentHistory,
	type RateMap,
	type RecurringExpense,
	type StoredPayment,
	unstoredEstimates,
} from "@money/shared";
import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { protectedProcedure } from "../index";
import { loadRates } from "./currency";

/**
 * The payment history of a recurring expense (`@money/shared`'s `paymentHistory`): the payments it actually
 * took, as the owner wrote them down, laid over its schedule. Lives under the plan router; mounted there.
 */

type PaymentRow = typeof recurringPayments.$inferSelect;

function toStored(r: PaymentRow): StoredPayment {
	return {
		id: String(r.id),
		dueDate: r.dueDate ?? undefined,
		date: r.date,
		amount: r.amount,
		currency: r.currency,
		status: r.status as PaymentStatus,
		note: r.note ?? undefined,
	};
}

export async function storedPayments(
	appDb: AppDb,
	expenseId: number,
): Promise<StoredPayment[]> {
	const rows = await appDb
		.select()
		.from(recurringPayments)
		.where(eq(recurringPayments.expenseId, expenseId));
	return rows.map(toStored);
}

/**
 * Insert statements that freeze the estimates the schedule draws for `exp` today, at the price it draws them
 * at — run before the expense's price changes, so the new price applies from then on and payments already
 * made keep the price they were made at.
 *
 * Only payments due after `since` (the day the expense was added) are frozen. Those fell due while the
 * app held this price for it. The ones up to that day were back-filled from whatever price was typed in when it
 * was added, so a price edit is as likely to be fixing that figure (a typo, a stale amount) as changing it,
 * and those estimates simply follow the new price until the owner writes the real ones down.
 */
export async function freezeEstimates(
	appDb: AppDb,
	exp: RecurringExpense,
	today: string,
	rates: RateMap,
	since: string,
) {
	const id = Number(exp.id);
	const history = paymentHistory(
		exp,
		await storedPayments(appDb, id),
		today,
		rates,
	);
	return unstoredEstimates(history)
		.filter((e) => e.dueDate != null && e.dueDate > since)
		.map((e) =>
			appDb
				.insert(recurringPayments)
				.values({
					expenseId: id,
					dueDate: e.dueDate ?? null,
					date: e.date,
					amount: e.amount,
					currency: e.currency,
					status: "estimated",
				})
				.onConflictDoNothing(),
		);
}

type BatchItem = Parameters<AppDb["batch"]>[0][number];

type Deps = {
	loadExpense: (appDb: AppDb, id: number) => Promise<RecurringExpense | null>;
	today: () => string;
};

/** A real day as YYYY-MM-DD. */
const isoDate = z
	.string()
	.refine(isISODate, "expected a real date as YYYY-MM-DD");

const expenseIdInput = z.object({
	expenseId: z.coerce.number().int().positive(),
});

const HISTORY_SHAPE =
	"Returns the expense's payment history: `entries` oldest first, each `{ id?, dueDate?, date, amount, currency, status, note? }` — `status` is paid (the owner wrote it down), estimated (the app's guess: today's price for a payment never written down, or the price of the time, kept when the price later changed) or skipped (never happened, not counted); an entry without `id` is an estimate never stored; one without `dueDate` is an extra charge outside the schedule. Also `total` (paid + estimated, in `currency`, the expense's own currency; `converted` is true when some entries were converted at today's rate) and the counts `paid`, `estimated`, `skipped`. Not matched to bank statements.";

export function paymentProcedures({ loadExpense, today }: Deps) {
	async function history(
		appDb: AppDb,
		rates: RateMap,
		expenseId: number,
	): Promise<PaymentHistory> {
		const exp = await loadExpense(appDb, expenseId);
		if (!exp) {
			throw new ORPCError("NOT_FOUND", {
				message: `no recurring expense #${expenseId}`,
			});
		}
		return paymentHistory(
			exp,
			await storedPayments(appDb, expenseId),
			today(),
			rates,
		);
	}

	return {
		payments: protectedProcedure
			.meta({
				mcp: {
					kind: "read",
					description: `The payments one recurring expense has taken, from its first payment up to today: what was actually paid each time, as the owner wrote it down, with estimates for the payments not written down. Input: \`expenseId\` (whole number, the expense's id). ${HISTORY_SHAPE}`,
				},
			})
			.input(expenseIdInput)
			.handler(async ({ context, input }) =>
				history(
					context.appDb,
					await loadRates(context.controlDb),
					input.expenseId,
				),
			),

		setPayment: protectedProcedure
			.meta({
				mcp: {
					kind: "write",
					description: `Write down one payment of a recurring expense: what was really paid, or that it was skipped. Input: \`expenseId\`; \`id\` (a stored payment's id, to edit it) or \`dueDate\` (YYYY-MM-DD, the scheduled date it stands for, as the payments tool lists it; omit both, or give \`dueDate\` "", for an extra charge outside the schedule); \`date\` (YYYY-MM-DD, when it was paid); \`amount\` (≥ 0); \`currency\` (ISO 4217, default the expense's); \`note\` (short text; "" or null clears it); \`status\` (paid | skipped, default paid); \`applyToLater\` (true = also set every later scheduled payment up to today, except skipped ones, to this amount and currency, as paid — for a price change such as a plan upgrade). ${HISTORY_SHAPE}`,
				},
			})
			.input(
				z.object({
					expenseId: z.coerce.number().int().positive(),
					id: z.coerce.number().int().positive().optional(),
					dueDate: z
						.string()
						.refine(
							(s) => s === "" || isISODate(s),
							'expected a real date as YYYY-MM-DD, or "" for an extra charge',
						)
						.transform((s) => (s === "" ? null : s))
						.nullable()
						.optional(),
					date: isoDate,
					amount: z.number().nonnegative(),
					currency: z.string().min(1).optional(),
					note: z
						.string()
						.trim()
						.max(120)
						.nullable()
						.transform((s) => s || null)
						.optional(),
					status: z.enum(["paid", "skipped"]).default("paid"),
					applyToLater: z.boolean().optional(),
				}),
			)
			.handler(async ({ context, input }) => {
				const { appDb } = context;
				const rates = await loadRates(context.controlDb);
				const exp = await loadExpense(appDb, input.expenseId);
				if (!exp) {
					throw new ORPCError("NOT_FOUND", {
						message: `no recurring expense #${input.expenseId}`,
					});
				}
				const values = {
					date: input.date,
					amount: input.amount,
					currency: input.currency ?? exp.currency ?? "INR",
					status: input.status,
					...(input.note !== undefined && { note: input.note }),
				};

				const stored = await storedPayments(appDb, input.expenseId);
				let dueDate: string | null = input.dueDate ?? null;
				function writeOne() {
					if (input.id != null) {
						const set =
							input.dueDate !== undefined ? { ...values, dueDate } : values;
						return appDb
							.update(recurringPayments)
							.set(set)
							.where(
								and(
									eq(recurringPayments.id, input.id),
									eq(recurringPayments.expenseId, input.expenseId),
								),
							);
					}
					const insert = appDb
						.insert(recurringPayments)
						.values({ expenseId: input.expenseId, dueDate, ...values });
					return dueDate
						? insert.onConflictDoUpdate({
								target: [
									recurringPayments.expenseId,
									recurringPayments.dueDate,
								],
								set: values,
							})
						: insert;
				}
				if (input.id != null) {
					const row = stored.find((p) => p.id === String(input.id));
					if (!row) {
						throw new ORPCError("NOT_FOUND", {
							message: `no payment #${input.id} on expense #${input.expenseId}`,
						});
					}
					if (input.dueDate === undefined) dueDate = row.dueDate ?? null;
				}
				const write = writeOne();

				// "From here on": every later scheduled payment up to today takes this price, skips aside. Read
				// off the history as it stands; the payment being written sits at `dueDate`, so it isn't among them.
				const later: BatchItem[] = [];
				if (input.applyToLater && dueDate) {
					const from = dueDate;
					const now = paymentHistory(exp, stored, today(), rates);
					const priced = {
						amount: values.amount,
						currency: values.currency,
						status: "paid" as const,
					};
					for (const e of now.entries) {
						if (!e.dueDate || e.dueDate <= from || e.status === "skipped")
							continue;
						if (input.id != null && e.id === String(input.id)) continue;
						later.push(
							e.id
								? appDb
										.update(recurringPayments)
										.set(priced)
										.where(eq(recurringPayments.id, Number(e.id)))
								: appDb
										.insert(recurringPayments)
										.values({
											expenseId: input.expenseId,
											dueDate: e.dueDate,
											date: e.date,
											...priced,
										})
										.onConflictDoNothing(),
						);
					}
				}
				await appDb.batch([write, ...later]);
				return history(appDb, rates, input.expenseId);
			}),

		removePayment: protectedProcedure
			.meta({
				mcp: {
					kind: "write",
					description: `Remove one stored payment of a recurring expense. A scheduled payment goes back to being an estimate at today's price; an extra charge is gone. Input: \`expenseId\` and \`id\` (the payment's id, from the payments tool). ${HISTORY_SHAPE}`,
				},
			})
			.input(expenseIdInput.extend({ id: z.coerce.number().int().positive() }))
			.handler(async ({ context, input }) => {
				await context.appDb
					.delete(recurringPayments)
					.where(
						and(
							eq(recurringPayments.id, input.id),
							eq(recurringPayments.expenseId, input.expenseId),
						),
					);
				return history(
					context.appDb,
					await loadRates(context.controlDb),
					input.expenseId,
				);
			}),

		confirmPayments: protectedProcedure
			.meta({
				mcp: {
					kind: "write",
					description: `Mark every estimated payment of a recurring expense as paid, at the amount it shows. Input: \`expenseId\`. ${HISTORY_SHAPE}`,
				},
			})
			.input(expenseIdInput)
			.handler(async ({ context, input }) => {
				const { appDb } = context;
				const rates = await loadRates(context.controlDb);
				const now = await history(appDb, rates, input.expenseId);
				const stmts = now.entries
					.filter((e) => e.status === "estimated")
					.map((e) =>
						e.id
							? appDb
									.update(recurringPayments)
									.set({ status: "paid" })
									.where(eq(recurringPayments.id, Number(e.id)))
							: appDb
									.insert(recurringPayments)
									.values({
										expenseId: input.expenseId,
										dueDate: e.dueDate ?? null,
										date: e.date,
										amount: e.amount,
										currency: e.currency,
										status: "paid",
									})
									.onConflictDoNothing(),
					);
				const [first, ...rest] = stmts;
				if (first) await appDb.batch([first, ...rest]);
				return history(appDb, rates, input.expenseId);
			}),
	};
}
