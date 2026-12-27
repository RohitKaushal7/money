/**
 * The official figures next to the owner's own (ADR-0021): which payer is which holding, what the holdings list or
 * the AIS is missing, how much tax has been taken and what is left, and a filed return against what was reported.
 * It points at differences and never says who is right.
 */

import type { Person } from "./people";
import { taxedAs } from "./people";
import { isLive, monthlyReturn } from "./plan";
import { daysUntil } from "./schedule";
import type { Regime, TaxInputs } from "./tax";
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
}

export interface OfficialPayer extends ReportedPayer {
	link: PayerLink | null;
	/** not_compared = not interest, or a year no longer compared with holdings */
	status: "linked" | "suggested" | "ignored" | "unmatched" | "not_compared";
	/** the holdings it is linked to, or may be */
	holdingIds: string[];
	/** its interest over the same months at today's rates; null when unknown */
	expected: number | null;
	/** more than double or less than half of `expected` */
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
	/** there are bank holdings whose interest is only reported after March */
	bankLater: boolean;
}

/** Kinds of holding whose payers report as they pay, and the ones that report after the year. */
const REPORTS_QUARTERLY: readonly InvestmentType[] = ["bond", "ncd", "p2p"];
const REPORTS_YEARLY: readonly InvestmentType[] = ["fd", "savings"];
const DAYS_A_MONTH = 365 / 12;

const isInterest = (c: TaxCategory) => INTEREST_CATEGORIES.includes(c);
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const min = (...dates: string[]) => dates.sort()[0] as string;
const max = (...dates: string[]) => dates.sort().at(-1) as string;

function yearOf(fy: string) {
	const start = Number(fy.slice(2, 6));
	return {
		start: `${start}-04-01`,
		end: `${start + 1}-03-31`,
		banksDue: `${start + 1}-07-01`,
		comparedUntil: `${start + 1}-12-31`,
	};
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
	ais: { lines: TaxLine[]; reportedTo: string | null } | null;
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
	// How far the file can speak for: its last payment, or the whole year once that is over.
	const until =
		compared === "just_ended" ? year.end : (ais?.reportedTo ?? null);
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

	const payers = reportedPayers(lines).map((p): OfficialPayer => {
		const link = findLink(p, input.links);
		const base = { ...p, link, expected: null, worthACheck: false };
		const interest = sum(
			p.income.filter((i) => isInterest(i.category)).map((i) => i.amount),
		);
		if (compared === null || !p.income.some((i) => isInterest(i.category)))
			return { ...base, status: "not_compared", holdingIds: [] };
		if (link?.ignored) return { ...base, status: "ignored", holdingIds: [] };

		// A holding that has matured since is still the one that paid.
		const linked = theirs
			.filter((h) => link?.holdingIds.includes(h.id))
			.map((h) => h.id);
		const holdingIds =
			linked.length > 0 ? linked : suggestHoldings(p.payer, candidates);
		if (holdingIds.length === 0)
			return { ...base, status: "unmatched", holdingIds };
		const expected = expectedOf(holdingIds);
		return {
			...base,
			status: linked.length > 0 ? "linked" : "suggested",
			holdingIds,
			expected,
			worthACheck:
				expected !== null &&
				expected > 0 &&
				(interest > expected * 2 || interest < expected / 2),
		};
	});

	const found = new Set(payers.flatMap((p) => p.holdingIds));
	const absent =
		compared === null || until === null || ais === null
			? []
			: candidates.filter(
					(h) =>
						!found.has(h.id) &&
						!input.fine.includes(h.id) &&
						(h.startDate === undefined || h.startDate <= until),
				);
	const banks = absent.filter((h) => REPORTS_YEARLY.includes(h.type));
	const banksDue = today >= year.banksDue;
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
		missing: absent
			.filter(
				(h) =>
					REPORTS_QUARTERLY.includes(h.type) || (banksDue && banks.includes(h)),
			)
			.map(({ id, name }) => ({ id, name })),
		bankLater: !banksDue && banks.length > 0,
	};
}

function paidFor(fy: string, lines: TaxLine[]): number {
	return sum(
		lines
			.filter((l) => l.source === "paid" && l.forFy === fy)
			.map((l) => l.amount),
	);
}

export interface StillToCover {
	/** the year's income it is worked out on, the salary aside */
	income: number;
	tax: number;
	taken: number;
	paid: number;
	left: number;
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
			ais: { lines: file.lines, reportedTo: null },
			hasReturn: false,
			links: file.links,
			investments,
			fine: [],
		});
		for (const p of payers) {
			if (p.link?.ignored === "not_mine") continue;
			const holdings = p.holdingIds.flatMap((id) => held.get(id) ?? []);
			// A held payer's interest is in the forecast already; anything else it pays isn't.
			const covered = holdings.length > 0;
			if (covered ? holdings.every((h) => taxedAs(h, people) !== null) : !mine)
				continue;
			for (const i of p.income) {
				if (i.category === "salary") continue;
				taken += i.tds;
				if (mine && !(covered && isInterest(i.category))) income += i.amount;
			}
		}
	}
	const tax = addedTax(input.me, income, input.rulesFy).added;
	return { income, tax, taken, paid, left: Math.max(0, tax - taken - paid) };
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
