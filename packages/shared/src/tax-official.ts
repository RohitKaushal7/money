/**
 * The official figures next to the owner's own (ADR-0021): which payer is which holding, what the holdings list or
 * the AIS is missing, how much tax has been taken and what is left, and a filed return against what was reported.
 * It points at differences and never says who is right.
 */

import type { Person } from "./people";
import { taxedAs } from "./people";
import { isLive, monthlyReturn } from "./plan";
import { daysUntil } from "./schedule";
import {
	compareRegimes,
	computeRegime,
	type Regime,
	type TaxInputs,
} from "./tax";
import {
	INTEREST_CATEGORIES,
	type ItrFigures,
	type TaxCategory,
	type TaxLine,
} from "./tax-files";
import { addedTax, forecastIncome } from "./tax-forecast";
import {
	type ReportedPayer,
	reportedPayers,
	samePayer,
	suggestHoldings,
} from "./tax-payers";
import type { Investment, InvestmentType } from "./types";

export const IGNORE_REASONS = ["gone", "not_mine", "other"] as const;
export type IgnoreReason = (typeof IGNORE_REASONS)[number];

/** What the owner has said about a payer, kept from one file to the next. */
export interface PayerLink {
	id: string;
	payer: string;
	/** every normalised name and TAN it has used */
	names: string[];
	tans: string[];
	holdingIds: string[];
	/** gone = sold or matured */
	ignored: IgnoreReason | null;
	/** the owner said it is none of the holdings, so none is suggested */
	none: boolean;
}

export interface OfficialPayer extends ReportedPayer {
	link: PayerLink | null;
	/** not_compared = not interest, or a year no longer compared with holdings */
	status: "linked" | "suggested" | "ignored" | "unmatched" | "not_compared";
	/** the holdings it is linked to, or may be */
	holdingIds: string[];
	/** what those holdings earn over the same months at today's rates; null when unknown */
	expected: number | null;
	/** all their payers together report more than double or less than half of `expected` */
	worthACheck: boolean;
}

export interface OfficialFigures {
	payers: OfficialPayer[];
	interest: number;
	/** tax taken, the salary's aside */
	tds: number;
	salary: { amount: number; tds: number };
	/** tax the person paid for this year */
	paid: number;
	/** whether the year is compared with holdings, and as what */
	compared: "current" | "just_ended" | null;
	/** holdings that should be in the AIS and aren't */
	missing: { id: string; name: string }[];
	/** holdings the owner said are fine not to be in it */
	fine: { id: string; name: string }[];
	/** there are bank holdings whose interest is only reported after March */
	bankLater: boolean;
	/** an estimate of the TDS still to come this year, if payers go on as they have; null when it can't be made */
	likely: number | null;
}

/** Kinds of holding whose payers report as they pay, and the ones that report after the year. */
const REPORTS_QUARTERLY: readonly InvestmentType[] = ["bond", "ncd", "p2p"];
const REPORTS_YEARLY: readonly InvestmentType[] = ["fd", "savings"];
const DAYS_A_MONTH = 365 / 12;

/**
 * What a holding can be the source of. A bond or deposit pays interest and nothing else, so its bank's dividends are
 * still something more; a holding of another kind (a REIT) may be paid out as anything.
 */
function pays(h: Investment, c: TaxCategory): boolean {
	if (c === "salary" || c === "tcs") return false;
	const interestOnly =
		REPORTS_QUARTERLY.includes(h.type) || REPORTS_YEARLY.includes(h.type);
	return isInterest(c) || !interestOnly;
}

const isInterest = (c: TaxCategory) => INTEREST_CATEGORIES.includes(c);
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const min = (...dates: string[]) => dates.sort()[0] as string;
const max = (...dates: string[]) => dates.sort().at(-1) as string;

function yearOf(fy: string) {
	const start = Number(fy.slice(2, 6));
	return {
		start: `${start}-04-01`,
		end: `${start + 1}-03-31`,
		/** a file made from here on has everything, the banks' yearly reports included */
		complete: `${start + 1}-07-01`,
		comparedUntil: `${start + 1}-12-31`,
	};
}

/** How far an AIS can speak for its year: all of it, to 31 March with the banks still to report, or part. */
export function aisReach(
	fy: string,
	ais: { reportedTo: string | null; fileDate: string | null },
): "whole" | "to_march" | "part" {
	const { end, complete } = yearOf(fy);
	if ((ais.fileDate ?? "") >= complete) return "whole";
	return (ais.reportedTo ?? "") >= end ? "to_march" : "part";
}

export function findLink(
	payer: Pick<ReportedPayer, "names" | "tans">,
	links: PayerLink[],
): PayerLink | null {
	return (
		links.find((l) => l.tans.some((t) => payer.tans.includes(t))) ??
		links.find((l) =>
			l.names.some((a) => payer.names.some((b) => samePayer(a, b))),
		) ??
		null
	);
}

interface FiguresInput {
	fy: string;
	/** whose file it is; null = the owner's */
	personId: string | null;
	today: string;
	ais: {
		lines: TaxLine[];
		reportedTo: string | null;
		/** when the file was made: it can't speak for anything later */
		fileDate: string | null;
	} | null;
	/** this year's return is here too */
	hasReturn: boolean;
	links: PayerLink[];
	/** everyone's, in INR */
	investments: Investment[];
	/** holdings the owner said are fine not to be in it */
	fine: string[];
}

export function officialFigures(input: FiguresInput): OfficialFigures {
	const { today, ais, personId } = input;
	const year = yearOf(input.fy);
	const compared =
		today <= year.end
			? "current"
			: !input.hasReturn && today <= year.comparedUntil
				? "just_ended"
				: null;
	const lines = ais?.lines ?? [];

	const theirs = input.investments.filter(
		(h) =>
			(h.ownerId ?? null) === personId &&
			h.incomeClass === "income" &&
			!h.taxFree &&
			h.active !== false,
	);
	const candidates = theirs.filter(
		(h) =>
			isLive(h, today) ||
			// Held for part of a year that has just ended.
			(compared === "just_ended" &&
				h.maturityDate !== undefined &&
				h.maturityDate >= year.start),
	);
	// How far the file can speak for. That goes by when it was made, not by today: last December's file still knows
	// nothing of March.
	const complete = ais !== null && aisReach(input.fy, ais) === "whole";
	const until = complete ? year.end : (ais?.reportedTo ?? null);
	const expectedOf = (ids: string[]): number | null => {
		if (until === null) return null;
		return sum(
			candidates
				.filter((h) => ids.includes(h.id))
				.map((h) => {
					const from = max(year.start, h.startDate ?? year.start);
					const to = min(until, h.maturityDate ?? until);
					return (
						(Math.max(0, daysUntil(to, from) + 1) / DAYS_A_MONTH) *
						monthlyReturn(h)
					);
				}),
		);
	};

	const matched = reportedPayers(lines).map((p) => {
		const link = findLink(p, input.links);
		const base = { ...p, link, holdingIds: [] as string[] };
		const interest = p.income.some((i) => isInterest(i.category));
		if (compared === null) return { ...base, status: "not_compared" as const };
		if (link?.ignored) return { ...base, status: "ignored" as const };
		const could = (h: Investment) => p.income.some((i) => pays(h, i.category));
		// A holding that has matured since is still the one that paid.
		const linked = theirs
			.filter((h) => link?.holdingIds.includes(h.id))
			.map((h) => h.id);
		if (linked.length > 0)
			return { ...base, status: "linked" as const, holdingIds: linked };
		const holdingIds = link?.none
			? []
			: suggestHoldings(p.payer, candidates.filter(could));
		if (holdingIds.length > 0)
			return { ...base, status: "suggested" as const, holdingIds };
		// Only interest is something the holdings list ought to know about.
		return {
			...base,
			status: interest ? ("unmatched" as const) : ("not_compared" as const),
		};
	});
	const payers = matched.map((p): OfficialPayer => {
		if (p.holdingIds.length === 0)
			return { ...p, expected: null, worthACheck: false };
		const expected = expectedOf(p.holdingIds);
		// Two payers can be behind one holding, so what it earned is what they paid together.
		const reported = sum(
			matched
				.filter((o) => o.holdingIds.some((id) => p.holdingIds.includes(id)))
				.map((o) => coveredBy(o, theirs)),
		);
		return {
			...p,
			expected,
			worthACheck:
				expected !== null &&
				expected > 0 &&
				(reported > expected * 2 || reported < expected / 2),
		};
	});

	const found = new Set(payers.flatMap((p) => p.holdingIds));
	const absent =
		compared === null || ais === null
			? []
			: candidates.filter(
					(h) =>
						!found.has(h.id) &&
						!input.fine.includes(h.id) &&
						(h.startDate === undefined || h.startDate <= (until ?? today)),
				);
	const banks = absent.filter((h) => REPORTS_YEARLY.includes(h.type));
	const expectedNow = absent.filter(
		(h) =>
			(until !== null && REPORTS_QUARTERLY.includes(h.type)) ||
			(complete && banks.includes(h)),
	);
	let likely: number | null = null;
	const { reportedTo } = ais ?? {};
	if (compared === "current" && reportedTo) {
		likely = sum(
			candidates.map((h) => {
				const from = max(reportedTo, h.startDate ?? reportedTo);
				const to = min(year.end, h.maturityDate ?? year.end);
				const months = Math.max(0, daysUntil(to, from)) / DAYS_A_MONTH;
				const behind = payers.filter((p) => p.holdingIds.includes(h.id));
				const paid = sum(behind.map((p) => p.amount));
				const share = paid > 0 ? sum(behind.map((p) => p.tds)) / paid : 0;
				return months * monthlyReturn(h) * share;
			}),
		);
	}
	const salary = lines.filter(
		(l) => l.source === "tds" && l.category === "salary",
	);
	const other = payers.flatMap((p) =>
		p.income.filter((i) => i.category !== "salary"),
	);
	return {
		payers,
		interest: sum(
			other.filter((i) => isInterest(i.category)).map((i) => i.amount),
		),
		tds: sum(other.map((i) => i.tds)),
		salary: {
			amount: sum(salary.map((l) => l.amount)),
			tds: sum(salary.map((l) => l.tds)),
		},
		paid: paidFor(input.fy, lines),
		compared,
		missing: expectedNow.map(({ id, name }) => ({ id, name })),
		fine: candidates
			.filter((h) => input.fine.includes(h.id))
			.map(({ id, name }) => ({ id, name })),
		bankLater: !complete && banks.length > 0,
		likely,
	};
}

/** How much of what a payer reported its holdings are the source of. */
function coveredBy(
	p: Pick<OfficialPayer, "income" | "holdingIds">,
	investments: Investment[],
): number {
	const holdings = investments.filter((h) => p.holdingIds.includes(h.id));
	return sum(
		p.income
			.filter((i) => holdings.some((h) => pays(h, i.category)))
			.map((i) => i.amount),
	);
}

function paidFor(fy: string, lines: TaxLine[]): number {
	return sum(
		lines
			.filter((l) => l.source === "paid" && l.forFy === fy)
			.map((l) => l.amount),
	);
}

/** Tax the owner says they have paid for the year, before an AIS has it. */
export interface PaidNote {
	id: string;
	amount: number;
	/** YYYY-MM-DD */
	date: string;
}

/** Instalments are a quarter apart and often equal, so only a payment from about the same time is the same one. */
const SAME_PAYMENT_DAYS = 45;

/** Which notes an AIS has caught up with. Each payment in it stands for one note: the same amount, nearest in time. */
function matchNotes(
	fy: string,
	notes: PaidNote[],
	lines: TaxLine[],
): (PaidNote & { inAis: boolean })[] {
	const listed = lines.filter((l) => l.source === "paid" && l.forFy === fy);
	return notes.map((n) => {
		// a file that gives no date can only go by the amount
		const apart = (l: TaxLine) =>
			l.date === null ? 0 : Math.abs(daysUntil(l.date, n.date));
		const [same] = listed
			.filter(
				(l) =>
					Math.round(l.amount) === Math.round(n.amount) &&
					apart(l) <= SAME_PAYMENT_DAYS,
			)
			.sort((a, b) => apart(a) - apart(b));
		if (same) listed.splice(listed.indexOf(same), 1);
		return { ...n, inAis: same !== undefined };
	});
}

export interface StillToCover {
	/** the year's income it is worked out on, the salary aside */
	income: number;
	tax: number;
	taken: number;
	/** by the AIS, plus the owner's notes it doesn't have yet */
	paid: number;
	left: number;
	notes: (PaidNote & { inAis: boolean })[];
}

/**
 * What the owner's income besides the salary still leaves them to pay this year, before any more TDS is cut. Both
 * sides are about the same income: a full year of what is held, plus what was already paid out by payers that are
 * held no longer or aren't in the app, against the tax taken on all of it. Tax on a holding is the owner's wherever
 * {@link taxedAs} says so, so the TDS on one in a spouse's name is found in the spouse's file.
 */
export function stillToCover(input: {
	fy: string;
	today: string;
	me: { inputs: TaxInputs; regime: Regime | null };
	rulesFy: string;
	/** everyone's, in INR */
	investments: Investment[];
	people: Person[];
	/** this year's AIS of the owner and of anyone else */
	files: { personId: string | null; lines: TaxLine[]; links: PayerLink[] }[];
	/** the owner's own notes of tax paid for the year */
	notes: PaidNote[];
}): StillToCover {
	const { today, people, investments } = input;
	const held = new Map(
		investments.flatMap((h) =>
			!h.taxFree && forecastIncome(h, today) !== null ? [[h.id, h]] : [],
		) as [string, Investment][],
	);
	let income = sum(
		[...held.values()]
			.filter((h) => taxedAs(h, people) === null)
			.map((h) => forecastIncome(h, today) ?? 0),
	);
	let taken = 0;
	let paid = 0;
	for (const file of input.files) {
		const mine = file.personId === null;
		if (mine) paid += paidFor(input.fy, file.lines);
		const { payers } = officialFigures({
			fy: input.fy,
			personId: file.personId,
			today,
			ais: { lines: file.lines, reportedTo: null, fileDate: null },
			hasReturn: false,
			links: file.links,
			investments,
			fine: [],
		});
		for (const p of payers) {
			if (p.link?.ignored === "not_mine") continue;
			const holdings = p.holdingIds.flatMap((id) => held.get(id) ?? []);
			const covered = holdings.length > 0;
			if (covered ? holdings.every((h) => taxedAs(h, people) !== null) : !mine)
				continue;
			for (const i of p.income) {
				if (i.category === "salary") continue;
				taken += i.tds;
				// What a holding pays is in the forecast already; anything more from its payer isn't.
				if (mine && !holdings.some((h) => pays(h, i.category)))
					income += i.amount;
			}
		}
	}
	const notes = matchNotes(
		input.fy,
		input.notes,
		input.files.find((f) => f.personId === null)?.lines ?? [],
	);
	paid += sum(notes.filter((n) => !n.inAis).map((n) => n.amount));
	const tax = addedTax(input.me, income, input.rulesFy).added;
	return {
		income,
		tax,
		taken,
		paid,
		left: Math.max(0, tax - taken - paid),
		notes,
	};
}

/**
 * What an ended year's holdings in other names brought in where the law taxes it as the owner's: it is reported in
 * that person's file, not the owner's. `leavesOut` names whoever's may be missing or short, so a figure without it
 * never passes for the whole.
 */
export function clubbedIncome(input: {
	fy: string;
	today: string;
	/** everyone's, in INR */
	investments: Investment[];
	people: Person[];
	/** the year's AIS of anyone but the owner */
	files: {
		personId: string;
		lines: TaxLine[];
		links: PayerLink[];
		reportedTo: string | null;
		fileDate: string | null;
	}[];
}): { income: number; tds: number; leavesOut: string[] } {
	const { fy, people, investments } = input;
	const { start, end } = yearOf(fy);
	const out = { income: 0, tds: 0, leavesOut: [] as string[] };
	for (const person of people) {
		const clubbed = investments.filter(
			(h) =>
				h.ownerId === person.id &&
				taxedAs(h, people) === null &&
				h.incomeClass === "income" &&
				!h.taxFree &&
				h.active !== false &&
				(h.startDate ?? start) <= end &&
				(h.maturityDate ?? end) >= start,
		);
		if (clubbed.length === 0) continue;
		const file = input.files.find((f) => f.personId === person.id);
		const found = new Set<string>();
		if (file) {
			const { payers } = officialFigures({
				fy,
				personId: person.id,
				today: input.today,
				ais: file,
				hasReturn: false,
				links: file.links,
				investments,
				fine: [],
			});
			for (const p of payers) {
				const theirs = clubbed.filter((h) => p.holdingIds.includes(h.id));
				if (theirs.length === 0) continue;
				for (const h of theirs) found.add(h.id);
				for (const i of p.income) {
					if (!theirs.some((h) => pays(h, i.category))) continue;
					out.income += i.amount;
					out.tds += i.tds;
				}
			}
		}
		if (
			!file ||
			aisReach(fy, file) !== "whole" ||
			clubbed.some((h) => !found.has(h.id))
		)
			out.leavesOut.push(person.name);
	}
	return out;
}

/** An estimate, to the nearest ₹100: it isn't surer than that. */
export const aboutRupees = (n: number) => Math.round(n / 100) * 100 || 0;

export interface LeftOnFiling {
	/** the whole year's, the salary's included */
	tax: number;
	/** all TDS and TCS */
	taken: number;
	/** by the AIS, plus the owner's notes it doesn't have */
	paid: number;
	/** negative = a refund */
	left: number;
	salary: number;
	otherIncome: number;
	regime: Regime;
	notes: (PaidNote & { inAis: boolean })[];
}

/**
 * What filing the return of a year that has ended would leave to pay, before interest for paying late. Income is
 * what the AIS reports, not the holdings: that is what the return will be checked against. Share and fund gains and
 * deductions aren't in it, so they are the owner's own. Null when the AIS has no salary: the tax taken on one would
 * be missing with it, and a typed salary would then look like a fortune still to pay.
 */
export function leftOnFiling(input: {
	fy: string;
	/** the year's AIS */
	lines: TaxLine[];
	links: PayerLink[];
	me: { inputs: TaxInputs; regime: Regime | null };
	notes: PaidNote[];
	/** what is in other names but taxed as the owner's, by {@link clubbedIncome} */
	clubbed?: { income: number; tds: number };
}): LeftOnFiling | null {
	const { fy, lines, me, clubbed = { income: 0, tds: 0 } } = input;
	const income = reportedPayers(lines)
		.filter((p) => findLink(p, input.links)?.ignored !== "not_mine")
		.flatMap((p) => p.income);
	const of = (ok: (c: TaxCategory) => boolean) =>
		sum(income.filter((i) => ok(i.category)).map((i) => i.amount));
	const salary = of((c) => c === "salary");
	if (salary === 0) return null;
	const otherIncome = of((c) => c !== "salary" && c !== "tcs") + clubbed.income;
	const taken = sum(income.map((i) => i.tds)) + clubbed.tds;
	const notes = matchNotes(fy, input.notes, lines);
	const paid =
		paidFor(fy, lines) +
		sum(notes.filter((n) => !n.inAis).map((n) => n.amount));
	const earned = { ...me.inputs, salary, otherIncome };
	const regime = me.regime ?? compareRegimes(earned, fy).recommended;
	const tax = computeRegime(earned, regime, fy).totalTax;
	return {
		tax,
		taken,
		paid,
		left: tax - taken - paid,
		salary,
		otherIncome,
		regime,
		notes,
	};
}

export interface ReturnDifferences {
	/** TDS claimed against TDS reported, for payers more than a rupee apart; `payer` null = not in the AIS */
	tds: {
		payer: string | null;
		tan: string;
		claimed: number;
		reported: number;
	}[];
	/** income more than ₹100 apart */
	income: {
		kind: "salary" | "interest" | "dividends";
		filed: number;
		reported: number;
	}[];
	/** commission and other income in the AIS, which a return may hold under interest */
	commission: number;
}

/** A filed return against the AIS of the same year. */
export function compareReturn(
	ais: TaxLine[],
	itr: { lines: TaxLine[]; figures: ItrFigures },
): ReturnDifferences {
	const deducted = ais.filter((l) => l.source === "tds");
	const byTan = (lines: TaxLine[]) => {
		const out = new Map<string, number>();
		for (const l of lines)
			if (l.payerId) out.set(l.payerId, (out.get(l.payerId) ?? 0) + l.tds);
		return out;
	};
	const reported = byTan(deducted);
	const claimed = byTan(itr.lines.filter((l) => l.source === "claimed"));
	const tds = [...new Set([...reported.keys(), ...claimed.keys()])]
		.map((tan) => ({
			payer: deducted.find((l) => l.payerId === tan)?.payer ?? null,
			tan,
			claimed: claimed.get(tan) ?? 0,
			reported: reported.get(tan) ?? 0,
		}))
		.filter((d) => Math.abs(d.claimed - d.reported) > 1)
		.sort(
			(a, b) =>
				Math.abs(b.claimed - b.reported) - Math.abs(a.claimed - a.reported),
		);

	const all = reportedPayers(ais).flatMap((p) => p.income);
	const of = (ok: (c: TaxCategory) => boolean) =>
		sum(all.filter((i) => ok(i.category)).map((i) => i.amount));
	const { figures } = itr;
	const income: ReturnDifferences["income"] = [
		{
			kind: "salary",
			filed: figures.salary,
			reported: of((c) => c === "salary"),
		},
		{ kind: "interest", filed: figures.interest, reported: of(isInterest) },
		{
			kind: "dividends",
			filed: figures.dividends,
			reported: of((c) => c === "dividend"),
		},
	];
	return {
		tds,
		income: income.filter((i) => Math.abs(i.filed - i.reported) > 100),
		commission: of((c) => c === "commission" || c === "other"),
	};
}
