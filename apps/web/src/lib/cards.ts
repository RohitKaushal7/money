import type {
	Bank,
	CardFacts,
	CardReview,
	CardUse,
	CreditCard,
	LimitEffect,
} from "@money/shared";
import {
	cleanWords,
	daysUntil,
	isPartialDate,
	nextAnniversary,
	normalizePhrase,
	toISODate,
} from "@money/shared";
import { istToday } from "@money/shared/notifications";
import type { client } from "@/utils/orpc";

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

/** What a card has coming besides its bill: the cycle being spent in, and its renewal or birthday. */
export function comingUp(card: CardView): string[] {
	if (card.closedOn) return [];
	const { cycleStart, nextBill } = card.dates;
	const { renewsOn } = card.fee;
	return [
		cycleStart && nextBill
			? `This cycle: ${shortDate(cycleStart)} to ${shortDate(nextBill)}`
			: null,
		renewsOn
			? `Fee renews ${shortDate(renewsOn)}`
			: card.anniversary
				? `Anniversary ${shortDate(card.anniversary)}`
				: null,
	].filter((t) => t !== null);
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

// ── the form ──────────────────────────────────────────────────────────────────────────────────────────

/** A line as it is typed; `key` only tells rows apart on screen. */
export interface UseRow {
	key: string;
	/** separated by commas */
	words: string;
	kind: CardUse["kind"];
	gets: string;
	condition: string;
	starred: boolean;
}

/** A card as it is typed: text everywhere, "" for what isn't noted. */
export interface CardForm {
	name: string;
	bank: string;
	last4: string;
	why: string;
	verdict: NonNullable<CreditCard["verdict"]> | "";
	usage: NonNullable<CreditCard["usage"]> | "";
	uses: UseRow[];
	notes: string;
	limitKind: "shared" | "own";
	ownLimit: string;
	/** a limit for its bank, asked for only while the bank has none */
	bankLimit: string;
	billDay: string;
	dueDay: string;
	opened: string;
	feeKind: "" | "free" | "amount" | "plan";
	feeAmount: string;
	feeWaiver: string;
	feeExpenseId: string;
	/** the linked expense is still being paid */
	feeLive: boolean;
	addFeeToPlan: boolean;
	/** `null` while the typed text isn't a date yet */
	closedOn: string | null;
	/** end the fee in Plan with the card */
	endFee: boolean;
}

type CardInput = Parameters<typeof client.cards.add>[0];
type CardPatch = Partial<CardInput>;

const str = (n: number | undefined) => (n === undefined ? "" : String(n));

export function formOf(card?: CardView, banks: Bank[] = []): CardForm {
	return {
		name: card?.name ?? "",
		bank: banks.find((b) => b.id === card?.bankId)?.name ?? "",
		last4: card?.last4 ?? "",
		why: card?.why ?? "",
		verdict: card?.verdict ?? "",
		usage: card?.usage ?? "",
		uses: (card?.uses ?? []).map((u, i) => ({
			key: `stored-${i}`,
			words: u.words.join(", "),
			kind: u.kind,
			gets: u.gets ?? "",
			condition: u.condition ?? "",
			starred: u.starred ?? false,
		})),
		notes: card?.notes ?? "",
		limitKind: card?.ownLimit === undefined ? "shared" : "own",
		ownLimit: str(card?.ownLimit),
		bankLimit: "",
		billDay: str(card?.billDay),
		dueDay: str(card?.dueDay),
		opened: openedText(card?.opened ?? ""),
		feeKind: card?.feeExpenseId
			? "plan"
			: card?.annualFee === undefined
				? ""
				: card.annualFee === 0
					? "free"
					: "amount",
		feeAmount: card?.annualFee ? String(card.annualFee) : "",
		feeWaiver: card?.feeWaiver ?? "",
		feeExpenseId: card?.feeExpenseId ?? "",
		feeLive: card?.fee.fromPlan ?? false,
		addFeeToPlan: false,
		closedOn: card?.closedOn ?? "",
		endFee: true,
	};
}

const MONTHS = [
	"jan",
	"feb",
	"mar",
	"apr",
	"may",
	"jun",
	"jul",
	"aug",
	"sep",
	"oct",
	"nov",
	"dec",
];

/** "2023" · "11-2023" · "Nov 2023" · "14-11-2023" → as stored; "" stays "", and null when it isn't a date. */
export function parseOpened(text: string): string | null {
	const t = text.trim();
	if (t === "" || isPartialDate(t)) return t;
	const [, month, year] = /^(\d{1,2}|[a-z]{3,9})[-/. ]+(\d{4})$/i.exec(t) ?? [];
	if (month && year) {
		const m = /^\d/.test(month)
			? Number(month)
			: MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
		const iso = `${year}-${String(m).padStart(2, "0")}`;
		return isPartialDate(iso) ? iso : null;
	}
	return toISODate(t);
}

/** What the field shows for a stored date: day first, like every other date in the app. */
export function openedText(iso: string): string {
	return iso.split("-").reverse().join("-");
}

const splitWords = (text: string) => cleanWords(text.split(","));
const isBlank = (u: UseRow) =>
	splitWords(u.words).length === 0 && !u.gets.trim() && !u.condition.trim();

/** Everything the form says, as the API takes it. A fee kept in Plan leaves the card's own figure out of it. */
function inputOf(f: CardForm): CardPatch {
	const text = (s: string) => s.trim() || null;
	const number = (s: string) => (s === "" ? null : Number(s));
	return {
		name: f.name.trim(),
		bank: text(f.bank),
		last4: text(f.last4),
		why: text(f.why),
		verdict: f.verdict || null,
		usage: f.usage || null,
		uses: f.uses
			.filter((u) => !isBlank(u))
			.map((u) => ({
				words: splitWords(u.words),
				kind: u.kind,
				...(u.gets.trim() && { gets: u.gets.trim() }),
				...(u.condition.trim() && { condition: u.condition.trim() }),
				...(u.kind === "good" && u.starred && { starred: true }),
			})),
		notes: f.notes.trim() ? f.notes : null,
		ownLimit: f.limitKind === "own" ? number(f.ownLimit) : null,
		billDay: number(f.billDay),
		dueDay: number(f.dueDay),
		opened: parseOpened(f.opened) || null,
		feeWaiver: text(f.feeWaiver),
		closedOn: f.closedOn || null,
		...(f.feeKind === "plan"
			? { feeExpenseId: Number(f.feeExpenseId) }
			: {
					feeExpenseId: null,
					annualFee:
						f.feeKind === "free"
							? 0
							: f.feeKind === "amount"
								? number(f.feeAmount)
								: null,
				}),
	};
}

/** Only what changed, so an edit never re-sends (or trips over) a field nobody touched. */
export function patchOf(base: CardForm, now: CardForm): CardPatch {
	const before: Record<string, unknown> = inputOf(base);
	return Object.fromEntries(
		Object.entries(inputOf(now)).filter(
			([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k]),
		),
	) as CardPatch;
}

/** Something to save besides the card itself. */
const wantsFeeInPlan = (f: CardForm) =>
	f.addFeeToPlan && f.feeKind === "amount" && Number(f.feeAmount) > 0;
/** The noted limit of the bank the form names, if any. */
export function notedLimit(f: CardForm, banks: Bank[]): number | undefined {
	const name = f.bank.trim().toLowerCase();
	return banks.find((b) => b.name.toLowerCase() === name)?.creditLimit;
}

// Typed while the bank had none. If the bank was then changed to one with a limit, that one stands.
const wantsBankLimit = (f: CardForm, banks: Bank[]) =>
	f.limitKind === "shared" &&
	f.bank.trim() !== "" &&
	f.bankLimit !== "" &&
	notedLimit(f, banks) === undefined;

export function isDirty(base: CardForm, now: CardForm, banks: Bank[]): boolean {
	return (
		Object.keys(patchOf(base, now)).length > 0 ||
		wantsFeeInPlan(now) ||
		wantsBankLimit(now, banks)
	);
}

/** The first thing in the way of saving, in words; undefined when there is nothing. */
export function problemIn(f: CardForm, today: string): string | undefined {
	const isDay = (s: string) =>
		s === "" || (Number.isInteger(Number(s)) && +s >= 1 && +s <= 31);
	const isAmount = (s: string) => s !== "" && Number(s) >= 0;
	const opened = parseOpened(f.opened);
	const lines = f.uses.filter((u) => !isBlank(u));
	const problems: [boolean, string][] = [
		[!f.name.trim(), "Give it a name"],
		[!/^(\d{4})?$/.test(f.last4.trim()), "Last 4 digits, or leave it empty"],
		[
			lines.some((u) => splitWords(u.words).length === 0),
			"One of the lines says what you get but not on what",
		],
		[
			lines.some((u) => splitWords(u.words).some((w) => w.length > 40)),
			"Keep each word or phrase under 40 letters",
		],
		[
			lines.some((u) => splitWords(u.words).length > 20),
			"Keep a line to 20 words, and add another for the rest",
		],
		[f.feeKind === "amount" && !isAmount(f.feeAmount), "Add the yearly fee"],
		[f.feeKind === "plan" && !f.feeExpenseId, "Pick its fee from Plan"],
		[!isDay(f.billDay), "Bill day is 1 to 31"],
		[!isDay(f.dueDay), "Due day is 1 to 31"],
		[
			opened === null,
			"When it was opened: a year, a month like 11-2023, or a date",
		],
		[
			opened !== null && opened > today.slice(0, opened.length),
			"That date hasn't come yet",
		],
		[f.limitKind === "own" && !isAmount(f.ownLimit), "Add its own limit"],
		[f.bankLimit !== "" && !isAmount(f.bankLimit), "That limit isn't a number"],
		[
			f.closedOn === null || f.closedOn > today,
			"That closing date isn't right",
		],
	];
	return problems.find(([wrong]) => wrong)?.[1];
}

/** Words used before that finish the one being typed, or any of them after a comma. */
export function suggestWords(
	text: string,
	known: string[],
	limit = 6,
): string[] {
	const parts = text.split(",");
	const typing = normalizePhrase(parts.at(-1) ?? "");
	const used = new Set(splitWords(text));
	return known
		.filter((w) => !used.has(w) && normalizePhrase(w).startsWith(typing))
		.slice(0, limit);
}

/** The text with the word being typed finished as `word`, ready for the next one. */
export function takeWord(text: string, word: string): string {
	const done = text.split(",").slice(0, -1);
	return `${[...done.map((w) => w.trim()), word].join(", ")}, `;
}

// ── saving ────────────────────────────────────────────────────────────────────────────────────────────

/** The calls a save makes, so its order and what happens when one fails can be tested without a server. */
export interface CardApi {
	addCard: (input: CardInput) => Promise<CardView>;
	updateCard: (input: CardPatch & { id: number }) => Promise<CardView | null>;
	updateBank: (input: { id: number; creditLimit: number }) => Promise<unknown>;
	addExpense: (input: {
		name: string;
		amount: number;
		cadence: "yearly";
		category: string;
		paidWith: string;
		startDate?: string;
	}) => Promise<{ id: string }>;
	updateExpense: (input: { id: number; endDate: string }) => Promise<unknown>;
}

export interface SaveResult {
	id: string;
	/** what couldn't be saved after the card was, in words */
	problem?: string;
	/** with a problem: the form as it is stored now, and as it should be, so Save tries only what is left */
	base?: CardForm;
	now?: CardForm;
}

/**
 * Save a card, then what goes with it: its bank's limit, its fee as an expense in Plan, or ending that fee when the
 * card closes. Throws only when the card itself couldn't be saved. After that a failure is reported with what is
 * left to do, and saving again with the returned forms does just that, never a second card or a second fee.
 */
export async function saveCard(
	api: CardApi,
	id: string | null,
	base: CardForm,
	now: CardForm,
	banks: Bank[] = [],
): Promise<SaveResult> {
	const patch = patchOf(base, now);
	const addBankLimit = wantsBankLimit(now, banks);
	let card: CardView | null = null;
	if (id === null)
		card = await api.addCard({ ...patch, name: now.name.trim() });
	else if (Object.keys(patch).length > 0 || addBankLimit) {
		// The bank goes along even when unchanged: the answer says which one the limit is for.
		card = await api.updateCard({
			id: Number(id),
			...patch,
			...(addBankLimit && { bank: now.bank.trim() }),
		});
		if (card === null) throw new Error("That card is gone.");
	}
	const savedId = card?.id ?? id ?? "";

	const failed: string[] = [];
	const stored: CardForm = { ...now, bankLimit: "", addFeeToPlan: false };
	const wanted: CardForm = { ...stored };

	if (addBankLimit)
		try {
			if (!card?.bankId) throw new Error("no bank");
			await api.updateBank({
				id: Number(card.bankId),
				creditLimit: Number(now.bankLimit),
			});
		} catch {
			failed.push("its bank's limit wasn't");
			wanted.bankLimit = now.bankLimit;
		}

	if (wantsFeeInPlan(now)) {
		wanted.addFeeToPlan = true;
		try {
			const renewsOn = nextAnniversary(
				parseOpened(now.opened) ?? undefined,
				istToday(),
			);
			const name = now.name.trim();
			const expense = await api.addExpense({
				name: `${name} fee`,
				amount: Number(now.feeAmount),
				cadence: "yearly",
				category: "fees_charges",
				paidWith: name,
				...(renewsOn && { startDate: renewsOn }),
			});
			// In Plan now, so all that can be left is the link.
			Object.assign(wanted, {
				addFeeToPlan: false,
				feeKind: "plan",
				feeExpenseId: expense.id,
			});
			await api.updateCard({
				id: Number(savedId),
				feeExpenseId: Number(expense.id),
			});
		} catch {
			failed.push("its fee wasn't added to Plan");
		}
	}

	if (now.closedOn && !base.closedOn && now.endFee && base.feeLive)
		try {
			await api.updateExpense({
				id: Number(base.feeExpenseId),
				endDate: now.closedOn,
			});
		} catch {
			failed.push("its fee wasn't ended in Plan");
			stored.closedOn = base.closedOn;
		}

	return failed.length === 0
		? { id: savedId }
		: {
				id: savedId,
				problem: `Card saved, but ${listed(failed)}. Try again.`,
				base: stored,
				now: wanted,
			};
}
