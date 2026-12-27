import { type AppDb, cards } from "@money/db";

/**
 * "Paid with" on a recurring expense: one text field that knows the owner's cards. Text that is a card's name is
 * stored as a link to the card, so it survives a rename and tells the Cards page the card is used; anything else
 * stays the text it is.
 */

export interface CardName {
	id: number;
	name: string;
	open: boolean;
}

export async function loadCardNames(appDb: AppDb): Promise<CardName[]> {
	const rows = await appDb
		.select({ id: cards.id, name: cards.name, closedOn: cards.closedOn })
		.from(cards);
	return rows.map(({ id, name, closedOn }) => ({ id, name, open: !closedOn }));
}

const key = (name: string) => name.trim().toLowerCase();

/**
 * What a stored expense is paid with. Text that names an open card counts as linked although the row says
 * otherwise: the card may have been added after the expense, and adding a card never rewrites expenses.
 */
export function readPaidWith(
	row: { paidWith: string | null; paidCardId: number | null },
	cards: CardName[],
): { paidWith?: string; paidCardId?: string } {
	const { paidWith: text, paidCardId } = row;
	const card =
		paidCardId !== null
			? cards.find((c) => c.id === paidCardId)
			: text !== null
				? cards.find((c) => c.open && key(c.name) === key(text))
				: undefined;
	if (card) return { paidWith: card.name, paidCardId: String(card.id) };
	return text ? { paidWith: text } : {};
}

/** The two columns for what the owner typed. `current` is the card the expense is linked to now, if any. */
export function storePaidWith(
	text: string | null,
	cards: CardName[],
	current: number | null,
): { paidWith: string | null; paidCardId: number | null } {
	const card =
		text === null
			? undefined
			: cards.find(
					(c) => (c.open || c.id === current) && key(c.name) === key(text),
				);
	return card
		? { paidWith: null, paidCardId: card.id }
		: { paidWith: text, paidCardId: null };
}
