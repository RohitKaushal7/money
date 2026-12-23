/**
 * Net-worth log compute (pure; ADR-0007). A dated series of total-net-worth points where each point
 * carries the **annualised growth** since the previous point, matching the owner's "old logs" sheet:
 *
 *     stepGrowth = (curr / prev − 1) × 365 / daysBetween      // simple annualisation, NOT compound
 *
 * Simple (not compound) annualisation is deliberate — it's what the sheet does, so a +₹40k jump over 2
 * days reads as a large annualised swing rather than being compressed. The headline is the compound CAGR
 * across the whole span. No DB, no framework.
 */

/** One line of what a net-worth figure was made of: a holding, a group of them, or the bank balance. */
export interface NetworthPart {
	name: string;
	/** `bank` is the statement balance; it is kept apart so a holding named "Bank" can't merge with it */
	kind: "holding" | "bank";
	/** INR */
	value: number;
}

/** A raw net-worth point (as stored in SQLite `networth_logs`). */
export interface NetworthLog {
	id?: number;
	/** YYYY-MM-DD */
	asOf: string;
	/** total net worth (INR) */
	value: number;
	source?: "manual" | "computed";
	note?: string;
	/** what the value was made of; absent on hand-entered points and on logs from before it was saved */
	breakdown?: NetworthPart[];
	/** today's computed value, on screen but not saved (see {@link withToday}) */
	live?: boolean;
}

/** A point with its annualised growth vs the previous point resolved. */
export interface NetworthPoint extends NetworthLog {
	/** annualised growth since the previous log; null for the first point (or if not computable) */
	growth: number | null;
	/** whole days since the previous log; null for the first point */
	days: number | null;
	/** INR since the previous log; null for the first point */
	change: number | null;
	/** that change as INR per month, so a week's gap and half a year's can be compared; null for the first point */
	pace: number | null;
}

export interface NetworthSeries {
	/** chronological (oldest → newest) */
	points: NetworthPoint[];
	first: number | null;
	latest: number | null;
	/** absolute change first → latest */
	change: number | null;
	/** compound CAGR first → latest: (last/first)^(365/spanDays) − 1; null when < 2 points or span 0 */
	cagr: number | null;
}

const MS_PER_DAY = 86_400_000;
const DAYS_PER_MONTH = 365 / 12;

/** UTC-midnight epoch of a YYYY-MM-DD (date-only maths, so no timezone/DST drift). null if unparseable. */
function dayEpoch(iso: string): number | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
	return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** Whole days from `a` to `b` (`b − a`). null if either date is unparseable. */
export function daysBetween(a: string, b: string): number | null {
	const ea = dayEpoch(a);
	const eb = dayEpoch(b);
	if (ea == null || eb == null) return null;
	return Math.round((eb - ea) / MS_PER_DAY);
}

/**
 * Simple annualised growth between two dated values: `(curr/prev − 1) × 365/days`.
 * null when the gap is non-positive or the starting value is zero (rate undefined).
 */
export function stepGrowth(
	prev: { value: number; asOf: string },
	curr: { value: number; asOf: string },
): number | null {
	const days = daysBetween(prev.asOf, curr.asOf);
	if (days == null || days <= 0 || prev.value === 0) return null;
	return (curr.value / prev.value - 1) * (365 / days);
}

/** Build the chronological series with per-step growth + the headline CAGR. Sorts by date ascending. */
export function networthSeries(logs: NetworthLog[]): NetworthSeries {
	const sorted = [...logs].sort((a, b) =>
		a.asOf < b.asOf ? -1 : a.asOf > b.asOf ? 1 : 0,
	);
	const points: NetworthPoint[] = sorted.map((log, i) => {
		const prev = i > 0 ? sorted[i - 1] : undefined;
		const days = prev ? daysBetween(prev.asOf, log.asOf) : null;
		const change = prev ? log.value - prev.value : null;
		return {
			...log,
			growth: prev ? stepGrowth(prev, log) : null,
			days,
			change,
			pace:
				change != null && days != null && days > 0
					? (change / days) * DAYS_PER_MONTH
					: null,
		};
	});
	const first = sorted[0];
	const last = sorted[sorted.length - 1];
	let cagr: number | null = null;
	if (first && last && first !== last && first.value > 0) {
		const span = daysBetween(first.asOf, last.asOf);
		if (span != null && span > 0) {
			cagr = (last.value / first.value) ** (365 / span) - 1;
		}
	}
	return {
		points,
		first: first?.value ?? null,
		latest: last?.value ?? null,
		change: first && last ? last.value - first.value : null,
		cagr,
	};
}

/**
 * The log with today's computed value on its end, so everything drawn from it (headline, growth, chart,
 * runway, freedom) runs up to now instead of stopping at the last time someone pressed a button.
 *
 * The added point is marked `live`. Nothing is added when today is already logged at that value, give or take
 * the paise no screen shows; when it is logged at a different one, the live value stands in for it. The newest
 * log can be dated a day after `today` (the server's day is UTC), and the live point still goes last.
 */
export function withToday(
	logs: NetworthLog[],
	today: { asOf: string; value: number },
): NetworthLog[] {
	const newest = logs.reduce<NetworthLog | undefined>(
		(a, b) => (!a || b.asOf > a.asOf ? b : a),
		undefined,
	);
	const asOf = newest && newest.asOf > today.asOf ? newest.asOf : today.asOf;
	if (newest?.asOf === asOf && isSameValue(newest.value, today.value)) {
		return logs;
	}
	return [
		...logs.filter((l) => l.asOf !== asOf),
		{ asOf, value: today.value, live: true },
	];
}

/** Equal to the rupee, which is as fine as net worth is ever shown. */
function isSameValue(a: number, b: number): boolean {
	return Math.abs(a - b) < 1;
}

/** A part beside what it was in the previous log. */
export interface NetworthPartChange extends NetworthPart {
	/** INR since the previous log; null when that log saved no breakdown */
	change: number | null;
}

/**
 * Where a log's change came from, biggest mover first. A part missing on either side counts as zero there, so
 * the changes always add up to the whole; without an earlier breakdown there are no changes, only sizes.
 */
export function partChanges(
	curr: NetworthPart[],
	prev: NetworthPart[] | undefined,
): NetworthPartChange[] {
	const bySize = (a: NetworthPart, b: NetworthPart) => b.value - a.value;
	if (!prev) return curr.map((p) => ({ ...p, change: null })).sort(bySize);
	const key = (p: NetworthPart) => `${p.kind}:${p.name}`;
	const before = new Map(prev.map((p) => [key(p), p.value]));
	const now = new Set(curr.map(key));
	return [
		...curr.map((p) => ({ ...p, change: p.value - (before.get(key(p)) ?? 0) })),
		...prev
			.filter((p) => !now.has(key(p)))
			.map((p) => ({ ...p, value: 0, change: -p.value })),
	].sort(
		(a, b) => Math.abs(b.change) - Math.abs(a.change) || b.value - a.value,
	);
}
