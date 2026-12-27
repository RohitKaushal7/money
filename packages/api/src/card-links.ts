import { type AppDb, cards, recurringExpenses } from "@money/db";
import { eq } from "drizzle-orm";
import { loadCardNames, readPaidWith } from "./paid-with";

/**
 * Why a card can't go yet, in words: something in Plan is paid with it, by link or by name, or is its fee. Null when
 * nothing points at it. Taking the card away regardless would leave those expenses paid with nothing.
 */
export async function whyCardStays(
	appDb: AppDb,
	id: number,
): Promise<string | null> {
	const [[card], expenses, names] = await Promise.all([
		appDb.select().from(cards).where(eq(cards.id, id)),
		appDb.select().from(recurringExpenses),
		loadCardNames(appDb),
	]);
	if (!card) return null;
	const paid = expenses.filter(
		(e) => readPaidWith(e, names).paidCardId === String(id),
	);
	if (paid.length > 0)
		return `${card.name} pays for ${paid.map((e) => e.name).join(", ")} in Plan. Change what ${paid.length === 1 ? "it is" : "they are"} paid with first.`;
	const fee = expenses.find((e) => e.id === card.feeExpenseId);
	return fee
		? `Its yearly fee is in Plan as ${fee.name}. Unlink the fee from the card first.`
		: null;
}
