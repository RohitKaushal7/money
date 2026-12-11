import { convert, type RateMap } from "./currency";
import { daysUntil, paymentDates, periodMonths } from "./schedule";
import type { RecurringExpense } from "./types";

/**
 * The payment history of a recurring expense: what it actually took, payment by payment.
 *
 * The schedule (`schedule.ts`) only knows today's price, so on its own it can only say "N payments × today's
 * amount" — wrong as soon as the price ever moved (car insurance at ₹25k, then ₹15k, then ₹6.5k). This file
 * lays the payments the owner has written down over the schedule:
 *
 * - a scheduled date with a stored payment shows that payment (paid, skipped, or an estimate the app froze at
 *   the price of the time when the price later changed);
 * - a scheduled date without one is an **estimate** at today's price, as before;
 * - a stored payment with no scheduled date is an extra charge (a prorated upgrade, a one-off fee).
 *
 * Nothing here is matched to a bank statement: "paid" means the owner said so.
 */

/** paid = the owner wrote it down; estimated = the app's guess; skipped = this payment never happened. */
export type PaymentStatus = "paid" | "estimated" | "skipped";

export const PAYMENT_STATUSES = ["paid", "estimated", "skipped"] as const;

/** A payment as stored. */
export interface StoredPayment {
	id: string;
	/** The scheduled date this payment stands for; absent for an extra charge outside the schedule. */
	dueDate?: string;
	/** When it was paid, YYYY-MM-DD; the scheduled date unless the owner moved it. */
	date: string;
	amount: number;
	currency: string;
	status: PaymentStatus;
	note?: string;
}

/** One line of the history, stored or drawn from the schedule. */
export interface PaymentEntry {
	/** The stored payment's id; absent for an estimate drawn from the schedule and never written down. */
	id?: string;
	/** The scheduled date this entry stands for; absent for an extra charge. */
	dueDate?: string;
	date: string;
	amount: number;
	currency: string;
	status: PaymentStatus;
	note?: string;
}

export interface PaymentHistory {
	/** Oldest first. */
	entries: PaymentEntry[];
	/** Paid + estimated (skipped left out), in `currency`. */
	total: number;
	/** The expense's own currency, which the total is in. */
	currency: string;
	/** True when some entries were in another currency and were converted at today's rate. */
	converted: boolean;
	paid: number;
	estimated: number;
	skipped: number;
}

/**
 * The history: the schedule's dates up to today, each shown by the stored payment that stands for it or as
 * an estimate at today's price, plus the extra charges.
 *
 * A stored payment claims its own scheduled date. If the schedule has moved since it was written (a corrected
 * first-payment date, a changed cadence), it claims the nearest free scheduled date within half a period
 * instead, so fixing a date never doubles a payment. One that finds no date: if it was paid, it still
 * happened and stays as an extra charge; an estimate or a skip for a date that no longer exists is dropped.
 */
export function paymentHistory(
	exp: RecurringExpense,
	stored: StoredPayment[],
	today: string,
	rates: RateMap,
): PaymentHistory {
	const currency = exp.currency ?? "INR";
	const dates = paymentDates(exp, today);
	const halfPeriodDays = (periodMonths(exp) ?? 0) * 15;

	const byDate = new Map<string, StoredPayment>();
	const leftover: StoredPayment[] = [];
	const extras: StoredPayment[] = [];
	const slots = new Set(dates);
	for (const p of [...stored].sort(byDue)) {
		if (!p.dueDate) extras.push(p);
		else if (slots.has(p.dueDate) && !byDate.has(p.dueDate))
			byDate.set(p.dueDate, p);
		else leftover.push(p);
	}
	for (const p of leftover) {
		const due = p.dueDate as string;
		let best: string | null = null;
		let bestGap = Number.POSITIVE_INFINITY;
		for (const d of dates) {
			if (byDate.has(d)) continue;
			const gap = Math.abs(daysUntil(d, due));
			if (gap <= halfPeriodDays && gap < bestGap) {
				best = d;
				bestGap = gap;
			}
		}
		if (best) byDate.set(best, p);
		else if (p.status === "paid") extras.push(p);
	}

	const entries: PaymentEntry[] = dates.map((d) => {
		const p = byDate.get(d);
		return p
			? entryOf(p, d)
			: {
					dueDate: d,
					date: d,
					amount: exp.amount,
					currency,
					status: "estimated",
				};
	});
	for (const p of extras) entries.push(entryOf(p, undefined));
	entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

	let total = 0;
	let converted = false;
	const count = { paid: 0, estimated: 0, skipped: 0 };
	for (const e of entries) {
		count[e.status]++;
		if (e.status === "skipped") continue;
		if (e.currency !== currency) converted = true;
		total += convert(e.amount, e.currency, currency, rates);
	}
	return { entries, total, currency, converted, ...count };
}

function entryOf(p: StoredPayment, dueDate: string | undefined): PaymentEntry {
	const e: PaymentEntry = {
		id: p.id,
		date: p.date,
		amount: p.amount,
		currency: p.currency,
		status: p.status,
	};
	if (dueDate) e.dueDate = dueDate;
	if (p.note) e.note = p.note;
	return e;
}

function byDue(a: StoredPayment, b: StoredPayment): number {
	const x = a.dueDate ?? a.date;
	const y = b.dueDate ?? b.date;
	return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * The estimates drawn from the schedule that were never written down — what to freeze, at the price they
 * were drawn at, before the expense's price changes, so a new price only ever applies from now on.
 */
export function unstoredEstimates(history: PaymentHistory): PaymentEntry[] {
	return history.entries.filter((e) => !e.id && e.status === "estimated");
}
