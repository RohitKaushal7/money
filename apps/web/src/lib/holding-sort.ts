import { toISODate } from "@money/shared";

/** How the Plan page's holdings are ordered. */
export type HoldingSort = "value" | "monthly" | "rate" | "maturity" | "name";

/** What a holding or a group is compared on, whichever level of the list it sits at. */
interface Keys {
	name: string;
	value: number;
	monthly: number;
	rate: number | null;
	/** ISO date, or null when it never matures (or has no date set) */
	maturity: string | null;
}

interface MemberLike {
	name: string;
	currentValue?: number;
	monthly: number;
	annualRate?: number;
	maturityDate?: string;
}

interface RollupLike<M extends MemberLike> {
	name: string;
	value: number;
	monthly: number;
	rate: number | null;
	members: M[];
}

/** The member that matures first, or undefined when none has a date. It is what dates a whole group. */
export function soonestMaturing<M extends Pick<MemberLike, "maturityDate">>(
	members: M[],
): M | undefined {
	let best: { member: M; date: string } | undefined;
	for (const member of members) {
		const date = toISODate(member.maturityDate);
		if (date && (!best || date < best.date)) best = { member, date };
	}
	return best?.member;
}

/** Nulls last: having no rate or no maturity date is not the same as the lowest or the latest one. */
function nullsLast<T>(a: T | null, b: T | null, cmp: (a: T, b: T) => number) {
	if (a == null || b == null) return a === b ? 0 : a == null ? 1 : -1;
	return cmp(a, b);
}

const byName = (a: Keys, b: Keys) =>
	a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

const COMPARE: Record<HoldingSort, (a: Keys, b: Keys) => number> = {
	value: (a, b) => b.value - a.value,
	monthly: (a, b) => b.monthly - a.monthly,
	rate: (a, b) => nullsLast(a.rate, b.rate, (x, y) => y - x),
	maturity: (a, b) =>
		nullsLast(a.maturity, b.maturity, (x, y) => (x < y ? -1 : x > y ? 1 : 0)),
	name: byName,
};

/** Sort by one key. Ties (a dozen bonds all at 12%) fall back to the larger holding, then the name. */
function sortBy<T>(rows: T[], sort: HoldingSort, keys: (row: T) => Keys): T[] {
	// a stored preference from another version of the app reads as the default
	const compare = COMPARE[sort] ?? COMPARE.value;
	return rows
		.map((row) => ({ row, k: keys(row) }))
		.sort(
			(a, b) => compare(a.k, b.k) || b.k.value - a.k.value || byName(a.k, b.k),
		)
		.map(({ row }) => row);
}

/**
 * Holdings in the chosen order, at both levels: the rows of the list, and the members inside each group.
 * A group is placed by its own totals and by its soonest maturity. Returns copies.
 */
export function sortRollups<M extends MemberLike, R extends RollupLike<M>>(
	rollups: (R & { members: M[] })[],
	sort: HoldingSort,
): (R & { members: M[] })[] {
	return sortBy(
		rollups.map((r) => ({
			...r,
			members: sortBy(r.members, sort, (m) => ({
				name: m.name,
				value: m.currentValue ?? 0,
				monthly: m.monthly,
				rate: m.annualRate ?? null,
				maturity: toISODate(m.maturityDate),
			})),
		})),
		sort,
		(r) => ({
			name: r.name,
			value: r.value,
			monthly: r.monthly,
			rate: r.rate,
			maturity: toISODate(soonestMaturing(r.members)?.maturityDate),
		}),
	);
}
