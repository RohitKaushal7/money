/**
 * What the app can say about a card from what the owner noted and what Plan knows: what it costs, whether it is
 * used, what closing it would change, and which cards are worth a look. Facts only; the owner decides.
 */

import { type CardDates, cardDates, nextAnniversary } from "./card-dates";
import type { Bank, CreditCard } from "./credit-card";
import { isLiveExpense, monthlyAmount } from "./plan";
import { daysUntil, nextPayment } from "./schedule";
import type { RecurringExpense } from "./types";

export interface CardWorld {
	/** YYYY-MM-DD */
	today: string;
	banks: Bank[];
	cards: CreditCard[];
	/** amounts already in INR */
	recurring: RecurringExpense[];
}

/** What closing a card does to the owner's credit limit. `amount` is absent when the limit isn't noted. */
export type LimitEffect =
	| { kind: "own"; amount: number }
	| { kind: "shared"; bank: string; amount?: number; withCards: string[] }
	| { kind: "last"; bank: string; amount?: number }
	| { kind: "unknown" };

export interface CardFacts {
	dates: CardDates;
	fee: {
		/** INR a year; 0 = free, null = not known */
		amount: number | null;
		/** from the linked expense in Plan rather than the card's own figure */
		fromPlan: boolean;
		/** when it is next charged; null when free or undated */
		renewsOn: string | null;
		/** the linked expense has its reminders switched off */
		muted: boolean;
	};
	anniversary: string | null;
	/** live expenses in Plan paid with it, its own fee aside */
	paysFor: { id: string; name: string }[];
	inUse: boolean;
	limitEffect: LimitEffect;
	/** opened the earliest of the open cards whose date is known */
	oldest: boolean;
	/** it is closed, but its fee in Plan carries on */
	feeStillRunning: boolean;
}

export interface CardReview {
	cardId: string;
	/** closing = marked to close; unused = costs money, no sign of use; renewing = its fee is near */
	reason: "closing" | "unused" | "renewing";
	/** the last day to ask the bank, in time for the renewal */
	closeBy: string | null;
	closeByPassed: boolean;
}

/** Banks have seven working days to act on a request to close a card. */
const DAYS_TO_CLOSE = 10;
const RENEWS_SOON_DAYS = 60;

const isOpen = (c: CreditCard) => !c.closedOn;
const sharesLimit = (c: CreditCard) => c.ownLimit === undefined;

function feeOf(card: CreditCard, world: CardWorld): CardFacts["fee"] {
	const { today } = world;
	const linked = world.recurring.find(
		(e) => e.id === card.feeExpenseId && isLiveExpense(e, today),
	);
	const amount = linked
		? Math.round(monthlyAmount(linked, today) * 1200) / 100
		: (card.annualFee ?? null);
	// A dated expense knows when it is next charged, or that it isn't: one that ends first never renews.
	const renewsOn = linked?.startDate
		? nextPayment(linked, today)
		: nextAnniversary(card.opened, today);
	return {
		amount,
		fromPlan: linked !== undefined,
		renewsOn: amount ? renewsOn : null,
		muted: linked?.remind === false,
	};
}

function limitEffectOf(card: CreditCard, world: CardWorld): LimitEffect {
	if (card.ownLimit !== undefined)
		return { kind: "own", amount: card.ownLimit };
	const bank = world.banks.find((b) => b.id === card.bankId);
	if (!bank) return { kind: "unknown" };
	const withCards = world.cards
		.filter(
			(c) =>
				c.id !== card.id && c.bankId === bank.id && isOpen(c) && sharesLimit(c),
		)
		.map((c) => c.name);
	const known = { bank: bank.name, amount: bank.creditLimit };
	return withCards.length > 0
		? { kind: "shared", ...known, withCards }
		: { kind: "last", ...known };
}

function isOldest(card: CreditCard, cards: CreditCard[]): boolean {
	if (!isOpen(card) || !card.opened) return false;
	const opened = card.opened;
	// "2022" sorts before "2022-03": a bare year counts as its start.
	return cards.every((c) => !isOpen(c) || !c.opened || c.opened >= opened);
}

export function cardFacts(card: CreditCard, world: CardWorld): CardFacts {
	const { today } = world;
	const paysFor = world.recurring
		.filter(
			(e) =>
				e.paidCardId === card.id &&
				e.id !== card.feeExpenseId &&
				isLiveExpense(e, today),
		)
		.map(({ id, name }) => ({ id, name }));
	const { closedOn } = card;
	return {
		dates: cardDates(card, today),
		fee: feeOf(card, world),
		anniversary: nextAnniversary(card.opened, today),
		paysFor,
		inUse:
			card.usage === "regular" || card.usage === "rare" || paysFor.length > 0,
		limitEffect: limitEffectOf(card, world),
		oldest: isOldest(card, world.cards),
		feeStillRunning:
			closedOn !== undefined &&
			world.recurring.some(
				(e) =>
					e.id === card.feeExpenseId &&
					isLiveExpense(e, today) &&
					(!e.endDate || e.endDate > closedOn),
			),
	};
}

/**
 * The owner's credit limit: each bank's once, however many cards draw on it, plus every limit a card has to
 * itself. `of` is how many limits there are, `known` how many of them are noted.
 */
export function totalLimit(
	banks: Bank[],
	cards: CreditCard[],
): { total: number; known: number; of: number } {
	const open = cards.filter(isOpen);
	const shared = open.filter(sharesLimit);
	const limits = [
		...open.filter((c) => !sharesLimit(c)).map((c) => c.ownLimit),
		...banks
			.filter((b) => shared.some((c) => c.bankId === b.id))
			.map((b) => b.creditLimit),
		...shared
			.filter((c) => !banks.some((b) => b.id === c.bankId))
			.map(() => undefined),
	];
	const noted = limits.filter((l) => l !== undefined);
	return {
		total: noted.reduce((sum, l) => sum + l, 0),
		known: noted.length,
		of: limits.length,
	};
}

function daysBefore(iso: string, days: number): string {
	const d = new Date(`${iso}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() - days);
	return d.toISOString().slice(0, 10);
}

/** Open cards worth a look, the soonest to act on first. An unused card that costs nothing isn't one. */
export function reviewCards(world: CardWorld): CardReview[] {
	const { today } = world;
	const found: (CardReview & { name: string })[] = [];
	for (const card of world.cards) {
		if (!isOpen(card)) continue;
		const { fee, inUse } = cardFacts(card, world);
		const costs = (fee.amount ?? 0) > 0;
		const renewsSoon =
			fee.renewsOn !== null &&
			daysUntil(fee.renewsOn, today) <= RENEWS_SOON_DAYS;
		const reason =
			card.verdict === "close"
				? "closing"
				: costs && !inUse && card.verdict !== "keep"
					? "unused"
					: renewsSoon
						? "renewing"
						: null;
		if (!reason) continue;
		const closeBy = fee.renewsOn && daysBefore(fee.renewsOn, DAYS_TO_CLOSE);
		found.push({
			cardId: card.id,
			reason,
			closeBy,
			closeByPassed: closeBy !== null && closeBy < today,
			name: card.name,
		});
	}
	return found
		.sort(
			(a, b) =>
				(a.closeBy ?? "9999").localeCompare(b.closeBy ?? "9999") ||
				a.name.localeCompare(b.name),
		)
		.map(({ name: _, ...review }) => review);
}
