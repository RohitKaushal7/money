import {
	type AppDb,
	investments,
	taxFiles,
	taxLines,
	taxPayers,
} from "@money/db";
import {
	fyLabelForDate,
	IGNORE_REASONS,
	isISODate,
	normalizePan,
	TAN,
	TAX_CATEGORIES,
	TAX_LINE_SOURCES,
} from "@money/shared";
import { istToday } from "@money/shared/notifications";
import { ORPCError } from "@orpc/server";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { recordChange } from "../change-log";
import { protectedProcedure } from "../index";
import {
	addPaidNote,
	forgetTaxFiles,
	listTaxFiles,
	loadOfficial,
	removePaidNote,
	saveTaxFile,
	setFine,
	whose,
} from "../tax-files-store";
import { FY_LABEL } from "../tax-profile";

/**
 * Official figures from the income tax portal (ADR-0021). The browser opens and reads the file; what arrives here is
 * the lines to keep, checked again one by one. Importing isn't offered to MCP: a file and its password belong on the
 * owner's device.
 */

const FIRST_FY = "FY2025-26";
const fy = z
	.string()
	.regex(FY_LABEL, 'must be a financial-year label like "FY2026-27"');
/** A year a file can be for: one the app has tax rules from, up to this one. The labels sort as they run. */
const fileFy = fy.refine(
	(y) => y >= FIRST_FY && y <= fyLabelForDate(istToday()),
	`must be from ${FIRST_FY} to this year`,
);
const pan = z.string().transform((raw, ctx) => {
	const clean = normalizePan(raw);
	if (clean !== null) return clean;
	ctx.addIssue({ code: "custom", message: "that isn't a PAN" });
	return z.NEVER;
});
const id = z.coerce.number().int().positive();
/** null or left out = the owner */
const personId = id.nullable().optional();

const rupees = z.number().nonnegative().max(1e12);
const signed = z.number().min(-1e12).max(1e12);
const day = z.string().refine(isISODate, "expected a real date as YYYY-MM-DD");
const line = z.object({
	source: z.enum(TAX_LINE_SOURCES),
	category: z.enum(TAX_CATEGORIES).nullable(),
	label: z.string().max(200).nullable(),
	payer: z.string().max(200),
	payerId: z.string().regex(TAN, "expected a TAN").nullable(),
	amount: rupees,
	tds: rupees,
	date: day.nullable(),
	forFy: fy.nullable(),
});
const base = {
	fy: fileFy,
	pan,
	fileDate: day.nullable(),
	lines: z.array(line).max(5000),
};
const fileInput = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("ais"),
		...base,
		reportedTo: day.nullable(),
		skipped: z
			.array(z.object({ name: z.string().max(200), count: z.number().int() }))
			.max(100),
		unread: z
			.array(z.object({ name: z.string().max(200), amount: rupees }))
			.max(1000),
	}),
	z.object({
		kind: z.literal("itr"),
		...base,
		figures: z.object({
			totalIncome: rupees,
			salary: rupees,
			interest: rupees,
			dividends: rupees,
			tax: rupees,
			interestCharged: rupees,
			tds: rupees,
			taxPaid: rupees,
			balance: signed,
			regime: z.enum(["old", "new"]),
		}),
	}),
]);

async function payerOrRefuse(appDb: AppDb, payerId: number) {
	const [payer] = await appDb
		.select()
		.from(taxPayers)
		.where(eq(taxPayers.id, payerId));
	if (!payer)
		throw new ORPCError("BAD_REQUEST", {
			message: `No payer has the id ${payerId}; see tax_files_official.`,
		});
	return payer;
}

export const taxFilesRouter = {
	list: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"The files the owner has imported from the income tax portal, for themselves and for people whose name holdings are in. Takes no input. Each has `id`, `personId` (null = the owner), `kind` (ais = what payers reported; itr = a filed return), `fy`, `reportedTo` (YYYY-MM-DD, the last payment an AIS knows of), `fileDate`, `importedOn` and `panMasked`. Read what they say with tax_files_official. Only the owner can import, in the app.",
			},
		})
		.handler(({ context }) => listTaxFiles(context.appDb)),

	/** Whose a file is, by the PAN in it. Not on MCP: it takes a full PAN. */
	whose: protectedProcedure
		.input(z.object({ pan }))
		.handler(({ context, input }) => whose(context.appDb, input.pan)),

	/** Keep a file the browser has read. Not on MCP. Logged as what it was, never what was in it. */
	save: protectedProcedure
		.input(z.object({ file: fileInput, personId }))
		.handler(async ({ context, input }) => {
			const { file } = input;
			const saved = await saveTaxFile(context.appDb, file, input.personId);
			await recordChange(context.appDb, {
				batchId: crypto.randomUUID(),
				at: new Date(),
				source: "app",
				procedure: "taxFiles.save",
				input: {
					kind: file.kind,
					fy: file.fy,
					personId: saved.personId,
					lines: file.lines.length,
				},
			});
			return saved;
		}),

	official: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"What the tax department has on one person for one year, next to the holdings. Input: `fy` (label like \"FY2026-27\"), optional `personId` (from people_list; left out or null = the owner). Returns `files`; `figures` from the AIS (null without one): `interest` reported and `tds` taken so far (the `salary` apart), `paid` (tax they paid themselves for the year), `payers` (each with `income` by category, `amount`, `tds`, `status` linked | suggested | ignored | unmatched | not_compared, `holdingIds`, `link` with the id to settle it by, `expected` = the same months at today's rates, a rough guide only, as bonds that repay principal earned more earlier), `missing` (holdings that should be in the AIS and aren't) `fine` (holdings the owner said are fine not to be), `bankLater` (bank interest is only reported after March, so its absence means nothing before then) and `likely` (an estimate of the TDS still to come this year; always call it an estimate); `cover` (the owner, this year, once a salary is saved; without an AIS nothing is taken yet): `tax` on the year's `income` besides the salary, `taken`, `paid` (with `notes`, payments the owner noted themselves; `inAis` true = the AIS has it now) and what is `left` to pay before more TDS is cut, share and fund gains left out; `filing` (the owner, a year that has ended and has no return yet, with an AIS that reaches its end and has the salary): an estimate of the whole year's `tax` by the AIS, `taken`, `paid` (with `notes`) and `left`, what filing would leave to pay (negative = a refund), before interest for paying late and with only the gains typed for that year; `banksIn` false = made before July, so bank interest may be missing, and `leavesOut` names people whose holdings are taxed as the owner's and may not be in it. Always call it an estimate; without one `filingGap` says why (no_rules, stops_early, salary_stops_early or no_salary); `returned` = the filed return's figures (`balance` negative = a refund); `differences` between return and AIS, `tds` by payer and `income` by kind. An AIS runs about a quarter late and payers correct it. Report differences as differences: never say income is undeclared or someone is wrong because one side lacks it. Amounts are INR.",
			},
		})
		.input(z.object({ fy, personId }))
		.handler(({ context, input }) =>
			loadOfficial(context, input.fy, input.personId ?? null),
		),

	link: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Say which holdings payers in the AIS are, so they are matched from now on. Input: `links`, a list of `{ payerId, holdingIds }`: `payerId` is a payer's `link.id` from tax_files_official, `holdingIds` the holdings (by id, in the same person's name) it pays for; an empty list says it is none of them, and none is suggested again. Replaces what was said about each before. Only link what the owner has confirmed. Changes no holding. Logged but not undoable; link again instead.",
			},
		})
		.input(
			z.object({
				links: z
					.array(z.object({ payerId: id, holdingIds: z.array(id).max(50) }))
					.min(1)
					.max(200),
			}),
		)
		.handler(async ({ context, input }) => {
			const { appDb } = context;
			for (const { payerId, holdingIds } of input.links) {
				const payer = await payerOrRefuse(appDb, payerId);
				const held = await appDb
					.select({ id: investments.id, ownerId: investments.ownerId })
					.from(investments)
					.where(inArray(investments.id, holdingIds));
				const theirs = held.filter((h) => h.ownerId === payer.personId);
				const lost = holdingIds.find((h) => !theirs.some((t) => t.id === h));
				if (lost !== undefined)
					throw new ORPCError("BAD_REQUEST", {
						message: `Holding ${lost} isn't in the name ${payer.payer} pays.`,
					});
			}
			const [first, ...rest] = input.links.map(({ payerId, holdingIds }) =>
				appDb
					.update(taxPayers)
					.set({
						holdingIds: [...new Set(holdingIds)],
						ignored: null,
						none: holdingIds.length === 0,
					})
					.where(eq(taxPayers.id, payerId)),
			);
			if (first) await appDb.batch([first, ...rest]);
			return { ok: true };
		}),

	ignore: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Set a payer in the AIS aside, so it stops being listed as not in the holdings. Input: `payerId` (its `link.id` from tax_files_official) and `reason`: gone (a holding sold or matured; its income still counts in the year's tax), not_mine (left out of everything), other, or null to stop ignoring it. Removes its links. Only as the owner says. Logged but not undoable; set it again instead.",
			},
		})
		.input(z.object({ payerId: id, reason: z.enum(IGNORE_REASONS).nullable() }))
		.handler(async ({ context, input }) => {
			await payerOrRefuse(context.appDb, input.payerId);
			await context.appDb
				.update(taxPayers)
				.set({ holdingIds: [], ignored: input.reason, none: false })
				.where(eq(taxPayers.id, input.payerId));
			return { ok: true };
		}),

	fine: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Say it is fine that a holding isn't in one year's AIS, so it stops being listed as missing (`fine` true), or list it again (`fine` false). Input: `fy`, `holdingId`, `fine`, optional `personId` (left out = the owner). Changes nothing on the holding. Logged but not undoable.",
			},
		})
		.input(z.object({ fy, personId, holdingId: id, fine: z.boolean() }))
		.handler(async ({ context, input }) => {
			await setFine(context.appDb, {
				...input,
				personId: input.personId ?? null,
			});
			return { ok: true };
		}),

	addPayment: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Note tax the owner says they have paid themselves for a year (advance or self-assessment tax), so it comes off what is still to pay before an AIS shows it. Input: `fy`, `amount` (INR), `date` (YYYY-MM-DD, not in the future). It stops counting once an imported AIS has a payment of the same amount for that year. Only what the owner says they paid. Returns the note with its `id`. Logged but not undoable; use tax_files_remove_payment.",
			},
		})
		.input(
			z.object({
				fy: fileFy,
				amount: z.number().positive().max(1e12),
				date: day,
			}),
		)
		.handler(({ context, input }) => {
			const starts = `${input.fy.slice(2, 6)}-04-01`;
			if (input.date < starts || input.date > istToday())
				throw new ORPCError("BAD_REQUEST", {
					message: `Tax for ${input.fy} is paid from 1 April ${input.fy.slice(2, 6)}, and not in the future.`,
				});
			return addPaidNote(context.appDb, input);
		}),

	removePayment: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Take back a note of tax paid. Input: `id` (from `cover.notes`, or `filing.notes` for a year that has ended, in tax_files_official). Logged but not undoable; add it again instead.",
			},
		})
		.input(z.object({ id }))
		.handler(async ({ context, input }) => {
			await removePaidNote(context.appDb, input.id);
			return { ok: true };
		}),

	remove: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Delete one imported tax file. Input: `id` (from tax_files_list). What the owner said about its payers is kept. Can't be undone except by importing the file again, so only when asked to.",
			},
		})
		.input(z.object({ id }))
		.handler(async ({ context, input }) => {
			const { appDb } = context;
			await appDb.batch([
				appDb.delete(taxLines).where(eq(taxLines.fileId, input.id)),
				appDb.delete(taxFiles).where(eq(taxFiles.id, input.id)),
			]);
			return { ok: true };
		}),

	/** The files saved under someone are not theirs: forget them and the PAN they came with. Not on MCP. */
	notMine: protectedProcedure
		.input(z.object({ personId: id.nullable() }))
		.handler(async ({ context, input }) => {
			await forgetTaxFiles(context.appDb, input.personId);
			await recordChange(context.appDb, {
				batchId: crypto.randomUUID(),
				at: new Date(),
				source: "app",
				procedure: "taxFiles.notMine",
				input,
			});
			return { ok: true };
		}),
};
