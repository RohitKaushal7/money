import { type AppDb, banks, type ControlDb, cards } from "@money/db";
import {
	type Bank,
	type CardFacts,
	type CardReview,
	type CardWorld,
	type CreditCard,
	cardFacts,
	reviewCards,
	totalLimit,
} from "@money/shared";
import { asc } from "drizzle-orm";
import { loadRates } from "./routers/currency";
import { listRecurring, recurringToInr } from "./routers/plan";

/**
 * The owner's cards with what follows from them (ADR-0020): one loader for the page, MCP and the reminders, so
 * none of them can work a fee or a due date out differently.
 */

export type CardView = CreditCard & CardFacts;

export interface CardsView {
	/** YYYY-MM-DD in India, the day everything here was worked out for */
	today: string;
	banks: Bank[];
	cards: CardView[];
	limits: { total: number; known: number; of: number };
	review: CardReview[];
}

export function toBank(r: typeof banks.$inferSelect): Bank {
	return {
		id: String(r.id),
		name: r.name,
		creditLimit: r.creditLimit ?? undefined,
	};
}

export function toCard(r: typeof cards.$inferSelect): CreditCard {
	return {
		id: String(r.id),
		name: r.name,
		bankId: r.bankId != null ? String(r.bankId) : undefined,
		last4: r.last4 ?? undefined,
		why: r.why ?? undefined,
		verdict: r.verdict ?? undefined,
		usage: r.usage ?? undefined,
		uses: r.uses,
		notes: r.notes ?? undefined,
		ownLimit: r.ownLimit ?? undefined,
		billDay: r.billDay ?? undefined,
		dueDay: r.dueDay ?? undefined,
		opened: r.opened ?? undefined,
		annualFee: r.annualFee ?? undefined,
		feeWaiver: r.feeWaiver ?? undefined,
		feeExpenseId: r.feeExpenseId != null ? String(r.feeExpenseId) : undefined,
		closedOn: r.closedOn ?? undefined,
	};
}

export async function loadCards(
	appDb: AppDb,
	controlDb: ControlDb,
	today: string,
): Promise<CardsView> {
	const [bankRows, cardRows, recurring, rates] = await Promise.all([
		appDb.select().from(banks).orderBy(asc(banks.name)),
		appDb.select().from(cards).orderBy(asc(cards.id)),
		listRecurring(appDb),
		loadRates(controlDb),
	]);
	const world: CardWorld = {
		today,
		banks: bankRows.map(toBank),
		cards: cardRows.map(toCard),
		recurring: recurring.map((e) => recurringToInr(e, rates)),
	};
	return {
		today,
		banks: world.banks,
		cards: world.cards.map((c) => ({ ...c, ...cardFacts(c, world) })),
		limits: totalLimit(world.banks, world.cards),
		review: reviewCards(world),
	};
}
