import type {
	Bank,
	CardFacts,
	CardReview,
	CardUse,
	CreditCard,
	LimitEffect,
} from "@money/shared";
import { daysUntil } from "@money/shared";

/** How the Cards page words things, and what its forms send. No React, so all of it is tested directly. */

export type CardView = CreditCard & CardFacts;
type Fmt = (inr: number) => string;

const SHORT = new Intl.DateTimeFormat("en-IN", {
	day: "numeric",
	month: "short",
	timeZone: "UTC",
});

/** "4 Nov". No year: every date a card has coming is within one. */
export function shortDate(iso: string): string {
	return SHORT.format(new Date(`${iso}T00:00:00Z`));
}

function listed(names: string[]): string {
	return names.length < 2
		? names.join("")
		: `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** "10% off · once a month": what a line gives and its catch, without its words. */
export function lineText(use: CardUse): string {
	return [use.gets, use.condition].filter(Boolean).join(" · ");
}

export function limitEffectText(e: LimitEffect, fmt: Fmt): string {
	if (e.kind === "unknown") return "Limit not noted";
	if (e.kind === "own") return `Its own ${fmt(e.amount)} limit goes`;
	const limit = e.amount === undefined ? "limit" : `${fmt(e.amount)} limit`;
	return e.kind === "shared"
		? `${e.bank}'s ${limit} stays, shared with ${listed(e.withCards)}`
		: `Your last card at ${e.bank}, so its ${limit} goes`;
}

/** Why a card is worth a look, and what to know before acting on it. */
export function reviewText(
	card: CardView,
	r: CardReview,
	today: string,
	fmt: Fmt,
): { headline: string; details: string[] } {
	const { amount, renewsOn } = card.fee;
	const fee = amount ? `${fmt(amount)} a year` : null;
	const headline =
		r.reason === "closing"
			? ["Marked to close", fee].filter(Boolean).join(" · ")
			: r.reason === "unused"
				? `${fee}, ${card.usage === "unused" ? "unused" : "no use marked"}`
				: (fee ?? "");

	const keeping = card.verdict === "keep";
	const days = renewsOn ? daysUntil(renewsOn, today) : null;
	const renews =
		renewsOn && days !== null
			? r.closeByPassed
				? days === 0
					? "Renews today"
					: `Renews in ${days} day${days === 1 ? "" : "s"}`
				: `Renews ${shortDate(renewsOn)}`
			: null;
	return {
		headline,
		details: [
			fee && card.feeWaiver ? `Fee waiver: ${card.feeWaiver}` : null,
			renews,
			...(keeping
				? []
				: [
						r.closeBy && !r.closeByPassed
							? `Ask to close by ${shortDate(r.closeBy)}`
							: null,
						limitEffectText(card.limitEffect, fmt),
						card.paysFor.length > 0
							? `Move first: ${card.paysFor.map((e) => e.name).join(", ")}`
							: null,
						card.oldest ? "Your oldest card" : null,
					]),
		].filter((d) => d !== null),
	};
}

/** Open cards under their bank, banks by name and cards without one last. */
export function groupByBank(view: {
	banks: Bank[];
	cards: CardView[];
}): { bank: Bank | null; cards: CardView[] }[] {
	const open = view.cards
		.filter((c) => !c.closedOn)
		.sort((a, b) => a.name.localeCompare(b.name));
	const known = new Set(view.banks.map((b) => b.id));
	return [
		...[...view.banks]
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((bank) => ({
				bank,
				cards: open.filter((c) => c.bankId === bank.id),
			})),
		{
			bank: null,
			cards: open.filter((c) => !c.bankId || !known.has(c.bankId)),
		},
	].filter((g) => g.cards.length > 0);
}
