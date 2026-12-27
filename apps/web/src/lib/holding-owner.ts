/** Narrowing the Plan page's holdings to one person's. */

interface MemberLike {
	ownerId?: string;
	currentValue?: number;
	annualRate?: number;
	monthly: number;
}

interface RollupLike<M extends MemberLike> {
	value: number;
	rate: number | null;
	monthly: number;
	members: M[];
}

/** `me` = in the app owner's own name; anything else but `all` is a person's id. */
export type OwnerFilter = "all" | "me" | (string & {});

/** Ids of the people, other than the owner, with something in the list; in the order they first appear. */
export function ownersIn(rollups: RollupLike<MemberLike>[]): string[] {
	return [
		...new Set(
			rollups.flatMap((r) => r.members.flatMap((m) => m.ownerId ?? [])),
		),
	];
}

/**
 * The rows holding something of one person's, each cut down to their members with its totals worked out again.
 * The rate stays the pre-tax one, weighted by value. Returns copies.
 */
export function filterRollups<M extends MemberLike, R extends RollupLike<M>>(
	rollups: (R & { members: M[] })[],
	owner: OwnerFilter,
): (R & { members: M[] })[] {
	if (owner === "all") return rollups;
	return rollups.flatMap((r) => {
		const members = r.members.filter((m) => (m.ownerId ?? "me") === owner);
		if (members.length === 0) return [];
		if (members.length === r.members.length) return [r];
		const value = members.reduce((s, m) => s + (m.currentValue ?? 0), 0);
		const yearly = members.reduce(
			(s, m) => s + (m.currentValue ?? 0) * (m.annualRate ?? 0),
			0,
		);
		return [
			{
				...r,
				members,
				value,
				monthly: members.reduce((s, m) => s + m.monthly, 0),
				rate: value > 0 ? yearly / value : null,
			},
		];
	});
}
