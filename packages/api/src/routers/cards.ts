import {
	type AppDb,
	banks,
	type ControlDb,
	cards,
	recurringExpenses,
} from "@money/db";
import {
	CARD_USAGES,
	CARD_VERDICTS,
	type CardHit,
	type CardUse,
	cleanWords,
	findCards,
	isISODate,
	isPartialDate,
} from "@money/shared";
import { istToday } from "@money/shared/notifications";
import { ORPCError } from "@orpc/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { type CardView, loadCards } from "../cards-view";
import { protectedProcedure } from "../index";
import { uniqueFailure } from "../unique";
import { listRecurring } from "./plan";

/**
 * The owner's credit cards, described in their own words (ADR-0020). The app remembers what they noted and works
 * out dates and costs from it; it never ranks cards. Cards are per-user state, in the user's own app.db.
 */

/** Optional text: "" and null both clear it. */
const text = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.nullable()
		.transform((s) => s || null)
		.optional();

const dayOfMonth = z.number().int().min(1).max(31).nullable().optional();
const rupees = z.number().nonnegative().nullable().optional();

/** Whether a date, of any precision, has started: "2026" has, once it is 2026. */
const hasCome = (date: string) => date <= istToday().slice(0, date.length);

const dateField = (valid: (s: string) => boolean, shape: string) =>
	z
		.string()
		.trim()
		.refine((s) => s === "" || valid(s), `expected ${shape}, or "" to clear it`)
		.refine((s) => s === "" || hasCome(s), "that date hasn't come yet")
		.nullable()
		.transform((s) => s || null)
		.optional();

/** A part of a line that isn't stored when blank. */
const detail = (max: number) =>
	z.string().trim().max(max).nullable().optional();

const useInput = z
	.object({
		words: z
			.array(z.string().max(80))
			.max(40)
			.transform(cleanWords)
			.refine((w) => w.length >= 1 && w.length <= 20, "1 to 20 words a line")
			.refine((w) => w.every((s) => s.length <= 40), "a word is too long"),
		kind: z.enum(["good", "bad"]),
		gets: detail(80),
		condition: detail(160),
		starred: z.boolean().optional(),
	})
	.refine(
		(u) => !(u.kind === "bad" && u.starred),
		"only a good line can be starred",
	)
	.transform(
		({ words, kind, gets, condition, starred }): CardUse => ({
			words,
			kind,
			...(gets && { gets }),
			...(condition && { condition }),
			...(starred && { starred }),
		}),
	);

// No defaults here: zod applies them to partial edits too, which would blank fields the caller left out.
const cardInput = z.object({
	name: z.string().trim().min(1).max(60),
	bank: text(60),
	last4: z
		.string()
		.trim()
		.regex(/^(\d{4})?$/, "only the last 4 digits, never the whole number")
		.nullable()
		.transform((s) => s || null)
		.optional(),
	why: text(300),
	verdict: z.enum(CARD_VERDICTS).nullable().optional(),
	usage: z.enum(CARD_USAGES).nullable().optional(),
	uses: z.array(useInput).max(40).optional(),
	notes: z
		.string()
		.max(20_000)
		.nullable()
		.transform((s) => (s?.trim() ? s : null))
		.optional(),
	ownLimit: rupees,
	billDay: dayOfMonth,
	dueDay: dayOfMonth,
	opened: dateField(isPartialDate, "YYYY, YYYY-MM or YYYY-MM-DD"),
	annualFee: rupees,
	feeWaiver: text(160),
	feeExpenseId: z.coerce.number().int().positive().nullable().optional(),
	closedOn: dateField(isISODate, "YYYY-MM-DD"),
});
type CardEdit = Partial<z.output<typeof cardInput>>;

const idInput = z.object({ id: z.coerce.number().int().positive() });

const CARD_FIELDS = [
	"Fields:",
	"`name` (what the owner calls the card);",
	"`bank` (the bank's name; made if new, matched in any case);",
	"`last4` (the last 4 digits only: never send, store or repeat more of a card number);",
	"`why` (why they have it, a sentence or two, max 300 characters);",
	"`verdict` (keep | unsure | close);",
	"`usage` (regular | rare | unused, as the owner says; a card that pays something in Plan counts as used anyway);",
	'`uses` (the lines that answer "which card do I pay with?", each `{ words, kind, gets, condition, starred }`: `words` are 1–20 short search words such as ["swiggy", "instamart"], `kind` is good or bad (bad = earns nothing there), `gets` what it gives ("10% off"), `condition` the catch ("once a month"), `starred` the owner\'s own pick. The word "everything else" on a good line marks the card to fall back on. The list REPLACES what is stored, so read the card with cards_list first and send back every line to keep. Star a line only when the owner has said it is their pick);',
	"`notes` (long free text, line breaks kept, also replaced whole; put a date beside terms you write there, since banks change them);",
	"`ownLimit` (INR, only for a card that doesn't share its bank's limit, such as one backed by an FD);",
	"`billDay` / `dueDay` (day of the month, 1–31);",
	"`opened` (YYYY, YYYY-MM or YYYY-MM-DD, as much as is known);",
	"`annualFee` (INR a year with GST; 0 = free for life; ignored while a fee expense is linked) and `feeWaiver` (in words);",
	"`feeExpenseId` (the id of the recurring expense in Plan that is this card's fee; only that counts in coverage);",
	"`closedOn` (YYYY-MM-DD once the card is closed; clearing it reopens the card).",
	"null clears any field except name and uses.",
].join(" ");

const nameTaken = (name: string | undefined) =>
	new ORPCError("CONFLICT", {
		message: `You already have a card called ${name}.`,
	});

/** The checks a schema can't make: the name is free, and the fee expense exists and is nobody else's. */
async function checkCard(
	appDb: AppDb,
	input: CardEdit,
	selfId?: number,
): Promise<void> {
	const others = (
		await appDb
			.select({
				id: cards.id,
				name: cards.name,
				feeExpenseId: cards.feeExpenseId,
			})
			.from(cards)
	).filter((c) => c.id !== selfId);
	const wanted = input.name?.toLowerCase();
	if (others.some((c) => c.name.toLowerCase() === wanted))
		throw nameTaken(input.name);

	const { feeExpenseId } = input;
	if (feeExpenseId == null) return;
	const [expense] = await appDb
		.select({ id: recurringExpenses.id })
		.from(recurringExpenses)
		.where(eq(recurringExpenses.id, feeExpenseId));
	if (!expense)
		throw new ORPCError("BAD_REQUEST", {
			message: `No recurring expense has the id ${feeExpenseId}; see plan_recurring, or add it first.`,
		});
	const taken = others.find((c) => c.feeExpenseId === feeExpenseId);
	if (taken)
		throw new ORPCError("CONFLICT", {
			message: `That expense is already ${taken.name}'s fee.`,
		});
}

/**
 * Write a card, and the bank it names if that is new, in one transaction. Returns the card's id, or null when an
 * edit matched no card.
 */
async function saveCard(
	appDb: AppDb,
	input: CardEdit,
	id?: number,
): Promise<number | null> {
	const { bank, ...rest } = input;
	const values = {
		...rest,
		...(bank !== undefined && {
			bankId:
				bank === null
					? null
					: sql<number>`(select id from banks where lower(name) = lower(${bank}))`,
		}),
	};
	const write =
		id === undefined
			? appDb
					.insert(cards)
					// The schema requires a name to add a card.
					.values(values as typeof values & { name: string })
					.returning({ id: cards.id })
			: appDb
					.update(cards)
					.set({ ...values, updatedAt: new Date() })
					.where(eq(cards.id, id))
					.returning({ id: cards.id });
	try {
		const rows = bank
			? (
					await appDb.batch([
						appDb.insert(banks).values({ name: bank }).onConflictDoNothing(),
						write,
					])
				)[1]
			: await write;
		return rows[0]?.id ?? null;
	} catch (e) {
		throw uniqueFailure(e) ? nameTaken(input.name) : e;
	}
}

async function viewOf(
	context: { appDb: AppDb; controlDb: ControlDb },
	id: number,
): Promise<CardView> {
	const { cards: all } = await loadCards(
		context.appDb,
		context.controlDb,
		istToday(),
	);
	const card = all.find((c) => c.id === String(id));
	if (!card) throw new Error(`card ${id} is gone`);
	return card;
}

export const cardsRouter = {
	list: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"The owner's credit cards, bank by bank, in their own words. Takes no input. Returns `today`; `banks` (`id`, `name`, `creditLimit` in INR shared by the bank's cards, absent = not known); `limits` (`total` INR with a shared limit counted once, `known` of `of` limits noted); `review` (cards worth a look: `reason` closing = marked to close, unused = costs money with no sign of use, renewing = its fee is near; `closeBy` = the last day to ask the bank in time); and `cards`, each with its stored fields (`uses`, `notes`, `verdict`, `usage`, …) plus what follows from them: `dates` (`cycleStart`, `nextBill`, `nextDue`, and `payBy` = when something bought today must be paid), `fee` (`amount` INR a year, null = not known; `renewsOn`), `anniversary`, `paysFor` (expenses in Plan paid with it), `inUse`, `limitEffect` (what closing does to the credit limit), `oldest`, `feeStillRunning` (closed, but its fee in Plan carries on). Absent fields are not noted, which is not the same as none.",
			},
		})
		.handler(({ context }) =>
			loadCards(context.appDb, context.controlDb, istToday()),
		),

	find: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					'Which card to pay with: what the owner has noted about each open card for something they are paying for. Input: `query` (a few words, e.g. "insurance", "swiggy", "flights"). Returns five groups: `pick` (the owner\'s own choice), `good` (also good), `fallback` (their card for everything else, only when nothing above matched), `nothing` (earns nothing on it) and `notNoted` (the owner hasn\'t said; NOT the same as earning nothing). Each entry has `cardId`, `name`, the matching `good` lines, `bad` lines (`full` false = it is about something narrower, only a caution), `payBy` when known, and `closing` when marked to close. The app doesn\'t rank cards; neither should you beyond this.',
			},
		})
		.input(z.object({ query: z.string().trim().min(1).max(80) }))
		.handler(async ({ context, input }) => {
			const view = await loadCards(
				context.appDb,
				context.controlDb,
				istToday(),
			);
			const byId = new Map(view.cards.map((c) => [c.id, c]));
			const named = (hits: CardHit[]) =>
				hits.map((hit) => {
					const card = byId.get(hit.cardId);
					return {
						...hit,
						name: card?.name ?? "",
						payBy: card?.dates.payBy,
						closing: card?.verdict === "close",
					};
				});
			const r = findCards(input.query, view.cards);
			return {
				pick: named(r.pick),
				good: named(r.good),
				fallback: named(r.fallback),
				nothing: named(r.nothing),
				notNoted: named(r.notNoted),
			};
		}),

	add: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "cards",
				operation: "insert",
				description: `Add a credit card the owner holds. Only \`name\` is required. ${CARD_FIELDS} Returns the card as cards_list shows it. Undoable via the change log.`,
			},
		})
		.input(cardInput)
		.handler(async ({ context, input }) => {
			await checkCard(context.appDb, input);
			const id = await saveCard(context.appDb, input);
			if (id === null) throw new Error("insert failed");
			return viewOf(context, id);
		}),

	update: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "cards",
				operation: "update",
				description: `Edit one of the owner's credit cards; only the fields given change. Input: \`id\` (whole number, the card's id) plus any of the fields below. ${CARD_FIELDS} Returns the card as cards_list shows it, or null if none has that id. When you close a card and \`feeStillRunning\` comes back true, its fee still counts in Plan: end it with plan_update_recurring (\`endDate\` = the closing date) if the owner agrees. Undoable via the change log.`,
			},
		})
		.input(cardInput.partial().extend(idInput.shape))
		.handler(async ({ context, input }) => {
			const { id, ...rest } = input;
			await checkCard(context.appDb, rest, id);
			const saved = await saveCard(context.appDb, rest, id);
			return saved === null ? null : viewOf(context, saved);
		}),

	remove: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "cards",
				operation: "delete",
				description:
					"Delete a card that was added by mistake. Input: `id` (whole number). A card the owner has closed should keep its record: set `closedOn` with cards_update instead. Refused while a recurring expense is paid with it or is its fee. Undoable via the change log.",
			},
		})
		.input(idInput)
		.handler(async ({ context, input }) => {
			const { appDb } = context;
			const [[card], recurring] = await Promise.all([
				appDb.select().from(cards).where(eq(cards.id, input.id)),
				listRecurring(appDb),
			]);
			if (!card) return { ok: true };
			const paid = recurring.filter((e) => e.paidCardId === String(card.id));
			if (paid.length > 0)
				throw new ORPCError("CONFLICT", {
					message: `${card.name} pays for ${paid.map((e) => e.name).join(", ")} in Plan. Change what ${paid.length === 1 ? "it is" : "they are"} paid with first.`,
				});
			const fee = recurring.find((e) => e.id === String(card.feeExpenseId));
			if (fee)
				throw new ORPCError("CONFLICT", {
					message: `Its yearly fee is in Plan as ${fee.name}. Unlink the fee from the card first.`,
				});
			await appDb.delete(cards).where(eq(cards.id, card.id));
			return { ok: true };
		}),
};
