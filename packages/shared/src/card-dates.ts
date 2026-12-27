/**
 * A card's calendar, from the two days of the month its owner knows: when the bill is made and when it is due.
 * Banks move these by a day now and then, so they are what to expect, not what the statement will say.
 */

import type { CreditCard } from "./credit-card";
import { daysInMonth } from "./schedule";

export interface CardDates {
	/** first day of the cycle being spent in now */
	cycleStart?: string;
	/** the bill today's spending lands on */
	nextBill?: string;
	/** the next date a bill has to be paid by */
	nextDue?: string;
	/** when something bought today has to be paid */
	payBy?: string;
}

/** `day` of the month `offset` months from month `m` of year `y`, on the last day when that month is shorter. */
function dayIn(y: number, m: number, offset: number, day: number): string {
	const total = y * 12 + (m - 1) + offset;
	const year = Math.floor(total / 12);
	const month = (total % 12) + 1;
	const d = Math.min(day, daysInMonth(year, month));
	return `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The first `day` of a month that `ok` accepts, looking from the month before `from`'s onwards. */
function firstDay(
	day: number,
	from: string,
	ok: (date: string) => boolean,
): string {
	const [y, m] = from.split("-").map(Number) as [number, number];
	let offset = -1;
	while (!ok(dayIn(y, m, offset, day))) offset++;
	return dayIn(y, m, offset, day);
}

function dayAfter(iso: string): string {
	const d = new Date(`${iso}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + 1);
	return d.toISOString().slice(0, 10);
}

/** What the days it is given can say; the rest is left out. Spending on the bill day counts in that day's bill. */
export function cardDates(
	card: Pick<CreditCard, "billDay" | "dueDay">,
	today: string,
): CardDates {
	const { billDay, dueDay } = card;
	if (billDay === undefined)
		return dueDay === undefined
			? {}
			: { nextDue: firstDay(dueDay, today, (d) => d >= today) };

	const nextBill = firstDay(billDay, today, (d) => d >= today);
	const [y, m] = nextBill.split("-").map(Number) as [number, number];
	const lastBill = dayIn(y, m, -1, billDay);
	const cycleStart = dayAfter(lastBill);
	if (dueDay === undefined) return { cycleStart, nextBill };

	const dueOf = (bill: string) => firstDay(dueDay, bill, (d) => d > bill);
	const lastDue = dueOf(lastBill);
	const payBy = dueOf(nextBill);
	return {
		cycleStart,
		nextBill,
		nextDue: lastDue >= today ? lastDue : payBy,
		payBy,
	};
}

/** The card's next birthday on or after today; null without at least the month it was opened in. */
export function nextAnniversary(
	opened: string | undefined,
	today: string,
): string | null {
	const [y, m, d = 1] = (opened ?? "").split("-").map(Number);
	if (!y || !m) return null;
	const thisYear = Number(today.slice(0, 4));
	for (let year = Math.max(y + 1, thisYear); ; year++) {
		const date = dayIn(year, m, 0, d);
		if (date >= today) return date;
	}
}
