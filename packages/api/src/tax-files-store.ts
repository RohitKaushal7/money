import {
	type AppDb,
	type ControlDb,
	people,
	settings,
	taxFiles,
	taxLines,
	taxPayers,
} from "@money/db";
import {
	type AisFile,
	aisReach,
	clubbedIncome,
	compareReturn,
	fyLabelForDate,
	type ItrFigures,
	type ItrFile,
	type LeftOnFiling,
	leftOnFiling,
	maskPan,
	type OfficialFigures,
	officialFigures,
	type PayerLink,
	type Person,
	type ReturnDifferences,
	reportedPayers,
	type StillToCover,
	samePayer,
	stillToCover,
	TAX_YEARS,
	type TaxLine,
	taxedAs,
} from "@money/shared";
import { istToday } from "@money/shared/notifications";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { investmentToInr, listInvestments } from "./holdings";
import { OWNER_PAN_KEY } from "./owner-pan";
import { loadRates } from "./routers/currency";
import { listPeople } from "./routers/people";
import { loadYearTax, resolveMyTax } from "./tax-profile";

/**
 * The tax department's figures as the owner imported them (ADR-0021): whose file one is, keeping it, and what it
 * says next to the holdings. Nothing here writes to a holding, and a PAN goes in and never comes out unmasked.
 */

const FINE_KEY = "tax.ais_fine";
/** Rows a single insert may hold, well inside SQLite's limit on bound values. */
const CHUNK = 500;

/** `null` = the owner, here and everywhere below. */
type PersonId = number | null;
const isPerson = (
	col: typeof taxFiles.personId | typeof taxPayers.personId,
	id: PersonId,
) => (id === null ? isNull(col) : eq(col, id));

async function readSetting(appDb: AppDb, key: string): Promise<unknown> {
	const [row] = await appDb
		.select()
		.from(settings)
		.where(eq(settings.key, key));
	return row?.value;
}
const putSetting = (appDb: AppDb, key: string, value: unknown) =>
	appDb
		.insert(settings)
		.values({ key, value })
		.onConflictDoUpdate({ target: settings.key, set: { value } });

async function ownerPan(appDb: AppDb): Promise<string | null> {
	const v = await readSetting(appDb, OWNER_PAN_KEY);
	return typeof v === "string" ? v : null;
}

export type Whose =
	| { known: true; personId: PersonId; name: string | null }
	| {
			known: false;
			/** whether it could be the owner's: no PAN is saved as theirs yet */
			me: boolean;
			/** the people it could be: those without a PAN */
			people: Person[];
	  };

export async function whose(appDb: AppDb, pan: string): Promise<Whose> {
	const [mine, [person], everyone] = await Promise.all([
		ownerPan(appDb),
		appDb.select().from(people).where(eq(people.pan, pan)),
		listPeople(appDb),
	]);
	if (mine === pan) return { known: true, personId: null, name: null };
	if (person) return { known: true, personId: person.id, name: person.name };
	return {
		known: false,
		me: mine === null,
		people: everyone.filter((p) => !p.panMasked),
	};
}

/** Whose file it is, by its PAN, or by what the owner says when the PAN is new. Refuses anything that contradicts. */
async function settleWhose(
	appDb: AppDb,
	pan: string,
	said: PersonId | undefined,
): Promise<{ personId: PersonId; isNew: boolean }> {
	const w = await whose(appDb, pan);
	if (w.known) {
		if (said !== undefined && said !== w.personId)
			throw new ORPCError("CONFLICT", {
				message: `That file is ${w.name ?? "yours"}${w.name ? "'s" : ""}, by its PAN.`,
			});
		return { personId: w.personId, isNew: false };
	}
	if (said === undefined)
		throw new ORPCError("BAD_REQUEST", { message: "Whose file is this?" });
	const allowed =
		said === null ? w.me : w.people.some((p) => p.id === String(said));
	if (!allowed)
		throw new ORPCError("CONFLICT", {
			message:
				said === null
					? "That file is for a different PAN from the one saved as yours."
					: "That file is for a different PAN from theirs.",
		});
	return { personId: said, isNew: true };
}

const toLink = (r: typeof taxPayers.$inferSelect): PayerLink => ({
	id: String(r.id),
	payer: r.payer,
	names: r.names,
	tans: r.tans,
	holdingIds: r.holdingIds.map(String),
	ignored: r.ignored,
	none: r.none,
});

/** Everyone who pays something but a salary in this file gets a row to settle, or their new name and TAN on the one they have. */
async function payerWrites(appDb: AppDb, personId: PersonId, lines: TaxLine[]) {
	const known = await appDb
		.select()
		.from(taxPayers)
		.where(isPerson(taxPayers.personId, personId));
	const seen = reportedPayers(lines).filter((p) =>
		p.income.some((i) => i.category !== "salary" && i.category !== "tcs"),
	);
	const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
	return seen.map((p) => {
		const row =
			known.find((k) => k.tans.some((t) => p.tans.includes(t))) ??
			known.find((k) =>
				k.names.some((a) => p.names.some((b) => samePayer(a, b))),
			);
		return row
			? appDb
					.update(taxPayers)
					.set({
						payer: p.payer,
						names: union(row.names, p.names),
						tans: union(row.tans, p.tans),
					})
					.where(eq(taxPayers.id, row.id))
			: appDb
					.insert(taxPayers)
					.values({ personId, payer: p.payer, names: p.names, tans: p.tans });
	});
}

export async function saveTaxFile(
	appDb: AppDb,
	file: AisFile | ItrFile,
	said: PersonId | undefined,
): Promise<{ id: number; personId: PersonId; replaced: boolean }> {
	const { personId, isNew } = await settleWhose(appDb, file.pan, said);
	const same = and(
		isPerson(taxFiles.personId, personId),
		eq(taxFiles.kind, file.kind),
		eq(taxFiles.fy, file.fy),
	);
	const old = await appDb
		.select({ id: taxFiles.id })
		.from(taxFiles)
		.where(same);
	const oldIds = old.map((o) => o.id);
	const payers =
		file.kind === "ais" ? await payerWrites(appDb, personId, file.lines) : [];
	const fileId = sql<number>`(select id from tax_files where ${same})`;
	const chunks = Array.from(
		{ length: Math.ceil(file.lines.length / CHUNK) },
		(_, i) => file.lines.slice(i * CHUNK, (i + 1) * CHUNK),
	);
	// One transaction: a failed save leaves the older file as it was.
	const [, , inserted] = await appDb.batch([
		appDb.delete(taxLines).where(inArray(taxLines.fileId, oldIds)),
		appDb.delete(taxFiles).where(inArray(taxFiles.id, oldIds)),
		appDb
			.insert(taxFiles)
			.values({
				personId,
				kind: file.kind,
				fy: file.fy,
				fileDate: file.fileDate,
				reportedTo: file.kind === "ais" ? file.reportedTo : null,
				summary:
					file.kind === "ais"
						? { skipped: file.skipped, unread: file.unread }
						: file.figures,
			})
			.returning({ id: taxFiles.id }),
		...chunks.map((lines) =>
			appDb.insert(taxLines).values(lines.map((l) => ({ ...l, fileId }))),
		),
		...payers,
		...(isNew
			? [
					personId === null
						? putSetting(appDb, OWNER_PAN_KEY, file.pan)
						: appDb
								.update(people)
								.set({ pan: file.pan })
								.where(eq(people.id, personId)),
				]
			: []),
	]);
	const id = inserted[0]?.id;
	if (id === undefined) throw new Error("the file wasn't saved");
	return { id, personId, replaced: oldIds.length > 0 };
}

export interface TaxFileInfo {
	id: string;
	/** null = the owner's */
	personId: string | null;
	kind: "ais" | "itr";
	fy: string;
	reportedTo: string | null;
	fileDate: string | null;
	/** YYYY-MM-DD in India */
	importedOn: string;
	panMasked: string | null;
}

export async function listTaxFiles(appDb: AppDb): Promise<TaxFileInfo[]> {
	const [rows, mine, everyone] = await Promise.all([
		appDb.select().from(taxFiles).orderBy(asc(taxFiles.fy), asc(taxFiles.id)),
		ownerPan(appDb),
		listPeople(appDb),
	]);
	return rows.map((r) => ({
		id: String(r.id),
		personId: r.personId === null ? null : String(r.personId),
		kind: r.kind,
		fy: r.fy,
		reportedTo: r.reportedTo,
		fileDate: r.fileDate,
		importedOn: istToday(r.createdAt),
		panMasked:
			r.personId === null
				? mine && maskPan(mine)
				: (everyone.find((p) => p.id === String(r.personId))?.panMasked ??
					null),
	}));
}

/** Forget one person's files and the PAN they came with, so the next import asks whose it is again. */
export async function forgetTaxFiles(
	appDb: AppDb,
	personId: PersonId,
): Promise<void> {
	const rows = await appDb
		.select({ id: taxFiles.id })
		.from(taxFiles)
		.where(isPerson(taxFiles.personId, personId));
	const ids = rows.map((r) => r.id);
	await appDb.batch([
		appDb.delete(taxLines).where(inArray(taxLines.fileId, ids)),
		appDb.delete(taxFiles).where(inArray(taxFiles.id, ids)),
		// Payers nobody has said anything about came only from those files.
		appDb
			.delete(taxPayers)
			.where(
				and(
					isPerson(taxPayers.personId, personId),
					isNull(taxPayers.ignored),
					eq(taxPayers.none, false),
					eq(taxPayers.holdingIds, []),
				),
			),
		personId === null
			? appDb.delete(settings).where(eq(settings.key, OWNER_PAN_KEY))
			: appDb.update(people).set({ pan: null }).where(eq(people.id, personId)),
	]);
}

type Fine = Record<string, number[]>;
const fineKey = (fy: string, personId: PersonId) => `${fy}:${personId ?? "me"}`;
async function readFine(appDb: AppDb): Promise<Fine> {
	const v = await readSetting(appDb, FINE_KEY);
	return v !== null && typeof v === "object" ? (v as Fine) : {};
}

export async function setFine(
	appDb: AppDb,
	o: { fy: string; personId: PersonId; holdingId: number; fine: boolean },
): Promise<void> {
	const all = await readFine(appDb);
	const key = fineKey(o.fy, o.personId);
	const ids = new Set(all[key]);
	if (o.fine) ids.add(o.holdingId);
	else ids.delete(o.holdingId);
	await putSetting(appDb, FINE_KEY, { ...all, [key]: [...ids] });
}

const PAID_KEY = "tax.paid_notes";
type StoredNote = { id: number; fy: string; amount: number; date: string };
async function readPaid(appDb: AppDb): Promise<StoredNote[]> {
	const v = await readSetting(appDb, PAID_KEY);
	return Array.isArray(v) ? (v as StoredNote[]) : [];
}

/** Note tax the owner has paid for a year, for until an AIS shows it. */
export async function addPaidNote(
	appDb: AppDb,
	note: Omit<StoredNote, "id">,
): Promise<StoredNote> {
	const notes = await readPaid(appDb);
	const added = { id: Math.max(0, ...notes.map((n) => n.id)) + 1, ...note };
	await putSetting(appDb, PAID_KEY, [...notes, added]);
	return added;
}

export async function removePaidNote(appDb: AppDb, id: number): Promise<void> {
	const notes = await readPaid(appDb);
	await putSetting(
		appDb,
		PAID_KEY,
		notes.filter((n) => n.id !== id),
	);
}

/** Before July a payer may still have months to report, and the salary's is the one that would change everything. */
export type FilingGap =
	| "no_rules"
	| "stops_early"
	| "salary_stops_early"
	| "no_salary";

export interface Official {
	fy: string;
	personId: string | null;
	files: { ais: TaxFileInfo | null; itr: TaxFileInfo | null };
	/** the AIS next to the holdings; null without one */
	figures: OfficialFigures | null;
	/** what an AIS had that isn't counted */
	skipped: AisFile["skipped"];
	unread: AisFile["unread"];
	/** the owner's, this year, once a salary is saved; without an AIS nothing counts as taken yet */
	cover: StillToCover | null;
	/**
	 * the owner's, for a year that has ended and has no return yet: what filing it would leave to pay, before
	 * interest for paying late. `banksIn` false = made before July, when banks have reported; `leavesOut` names whoever
	 * has holdings that are taxed as the owner's and may not be in it
	 */
	filing: (LeftOnFiling & { banksIn: boolean; leavesOut: string[] }) | null;
	/** why such a year with an AIS has no `filing` */
	filingGap: FilingGap | null;
	/** some of what is in this person's name is taxed as the owner's */
	clubbed: boolean;
	returned: ItrFigures | null;
	/** with both files, where they differ */
	differences: ReturnDifferences | null;
}

export async function loadOfficial(
	context: { appDb: AppDb; controlDb: ControlDb; uid: string },
	fy: string,
	personId: PersonId,
	today: string = istToday(),
): Promise<Official> {
	const { appDb } = context;
	const [infos, rows, payers, holdings, everyone, rates, fine, notes] =
		await Promise.all([
			listTaxFiles(appDb),
			appDb.select().from(taxFiles).where(eq(taxFiles.fy, fy)),
			appDb.select().from(taxPayers),
			listInvestments(appDb),
			listPeople(appDb),
			loadRates(context.controlDb),
			readFine(appDb),
			readPaid(appDb),
		]);
	const stored = await appDb
		.select()
		.from(taxLines)
		.where(
			inArray(
				taxLines.fileId,
				rows.map((r) => r.id),
			),
		)
		.orderBy(asc(taxLines.id));
	const investments = holdings.map((i) => investmentToInr(i, rates));
	const linesOf = (id: number): TaxLine[] =>
		stored
			.filter((l) => l.fileId === id)
			.map(({ id: _, fileId: __, ...line }) => line);
	const linksOf = (person: PersonId) =>
		payers.filter((p) => p.personId === person).map(toLink);
	const fileOf = (kind: "ais" | "itr") =>
		rows.find((r) => r.kind === kind && r.personId === personId);
	const infoOf = (row: (typeof rows)[number] | undefined) =>
		infos.find((i) => row && i.id === String(row.id)) ?? null;

	const ais = fileOf("ais");
	const itr = fileOf("itr");
	const summary = ais?.summary as
		| Pick<AisFile, "skipped" | "unread">
		| undefined;
	const returned = (itr?.summary as ItrFigures | undefined) ?? null;

	const current = fyLabelForDate(today);
	const paidNotes = notes
		.filter((n) => n.fy === fy)
		.map(({ id, amount, date }) => ({ id: String(id), amount, date }));

	let cover: StillToCover | null = null;
	if (personId === null && fy === current) {
		const my = await resolveMyTax(appDb, context.uid, fy);
		if (my.salary !== null)
			cover = stillToCover({
				fy,
				today,
				me: my,
				rulesFy: my.rulesFy,
				investments,
				people: everyone,
				files: rows
					.filter((r) => r.kind === "ais")
					.map((r) => ({
						personId: r.personId === null ? null : String(r.personId),
						lines: linesOf(r.id),
						links: linksOf(r.personId),
					})),
				notes: paidNotes,
			});
	}

	let filing: Official["filing"] = null;
	let filingGap: FilingGap | null = null;
	if (personId === null && fy < current && ais && !itr) {
		const lines = linesOf(ais.id);
		const reach = aisReach(fy, ais);
		const salaried = lines.filter(
			(l) => l.source === "tds" && l.category === "salary",
		);
		const march = `${Number(fy.slice(2, 6)) + 1}-03-01`;
		if (!(fy in TAX_YEARS)) filingGap = "no_rules";
		else if (reach === "part") filingGap = "stops_early";
		else if (
			reach === "to_march" &&
			salaried.length > 0 &&
			!salaried.some((l) => l.date !== null && l.date >= march)
		)
			filingGap = "salary_stops_early";
		else {
			const { leavesOut, ...clubbed } = clubbedIncome({
				fy,
				today,
				investments,
				people: everyone,
				files: rows
					.filter((r) => r.kind === "ais" && r.personId !== null)
					.map((r) => ({
						personId: String(r.personId),
						lines: linesOf(r.id),
						links: linksOf(r.personId),
						reportedTo: r.reportedTo,
						fileDate: r.fileDate,
					})),
			});
			const left = leftOnFiling({
				fy,
				lines,
				links: linksOf(personId),
				me: await loadYearTax(appDb, context.uid, fy),
				notes: paidNotes,
				clubbed,
			});
			if (left) filing = { ...left, banksIn: reach === "whole", leavesOut };
			else filingGap = "no_salary";
		}
	}
	const person = personId === null ? null : String(personId);
	return {
		fy,
		personId: person,
		files: { ais: infoOf(ais), itr: infoOf(itr) },
		figures: ais
			? officialFigures({
					fy,
					personId: person,
					today,
					ais: {
						lines: linesOf(ais.id),
						reportedTo: ais.reportedTo,
						fileDate: ais.fileDate,
					},
					hasReturn: itr !== undefined,
					links: linksOf(personId),
					investments,
					fine: (fine[fineKey(fy, personId)] ?? []).map(String),
				})
			: null,
		skipped: summary?.skipped ?? [],
		unread: summary?.unread ?? [],
		cover,
		filing,
		filingGap,
		clubbed:
			person !== null &&
			investments.some(
				(h) => h.ownerId === person && taxedAs(h, everyone) === null,
			),
		returned,
		differences:
			ais && itr && returned
				? compareReturn(linesOf(ais.id), {
						lines: linesOf(itr.id),
						figures: returned,
					})
				: null,
	};
}
