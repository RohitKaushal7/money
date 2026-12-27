import type { Person, PersonRelation } from "@money/shared";
import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/utils/orpc";

export const RELATION_LABEL: Record<PersonRelation, string> = {
	parent: "Parent",
	grandparent: "Grandparent",
	sibling: "Brother or sister",
	adult_child: "Adult child",
	spouse: "Spouse",
	minor_child: "Child under 18",
	sons_wife: "Son's wife",
	other: "Someone else",
};

/** Said wherever something in another person's name is taxed as the owner's. */
export function clubbingNote(relation: PersonRelation | undefined): string {
	return relation === "minor_child"
		? "Taxed as yours: a child's income counts as their parent's until they turn 18."
		: "Taxed as yours: income from money you give a spouse or son's wife counts as yours.";
}

/** The people holdings can be in the name of. `nameOf` is null for the app's owner. */
export function usePeople() {
	const { data } = useQuery(orpc.people.list.queryOptions());
	const people: Person[] = data ?? [];
	const nameOf = (id: string | null | undefined): string | null =>
		id == null
			? null
			: (people.find((p) => p.id === id)?.name ??
				(data ? "Unknown person" : null));
	return { people, nameOf };
}
