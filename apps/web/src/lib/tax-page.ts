import {
	daysUntil,
	type ForecastHolding,
	type ForecastPerson,
	type OfficialFigures,
} from "@money/shared";
import { taxedAsOwner, taxGroups } from "./tax-view";

/** Where the Tax page is, and what it says there. No React, so every boundary is tested directly. */

export type Tab = "overview" | "holdings" | "checks" | "regime";
/** Who Holdings and Checks are about, besides a person's id. */
export const ME = "me";
export const EVERYONE = "everyone";

/** What the address may hold. Defaults are left out of it. */
export interface TaxSearch {
	tab?: Exclude<Tab, "overview">;
	fy?: string;
	who?: string;
	/** a link to one holding's editor */
	holding?: string;
}

const TAB_NAMES = ["holdings", "checks", "regime"] as const;
/** A param that arrives as text, or as a number when the router reads `?who=1` as one. */
const asText = (v: unknown) =>
	typeof v === "string" || typeof v === "number" ? String(v) : "";

export function searchOf(raw: Record<string, unknown>): TaxSearch {
	const tab = TAB_NAMES.find((t) => t === raw.tab);
	const fy = asText(raw.fy);
	const who = asText(raw.who);
	const holding = asText(raw.holding);
	return {
		...(tab && { tab }),
		...(/^FY\d{4}-\d{2}$/.test(fy) && { fy }),
		...((/^\d+$/.test(who) || who === EVERYONE) && { who }),
		...(/^\d+$/.test(holding) && { holding }),
	};
}

/** A past year has no holdings: the app only keeps today's. */
export function tabsFor(fy: string, thisFy: string): Tab[] {
	return fy === thisFy
		? ["overview", "holdings", "checks", "regime"]
		: ["overview", "checks", "regime"];
}

/** The address made sense of: a year, tab or person that isn't there falls back to one that is. */
export function placeOf(
	search: TaxSearch,
	has: { thisFy: string; years: string[]; people: string[] },
): { fy: string; tab: Tab; who: string } {
	const linked = search.holding !== undefined;
	const fy =
		!linked && search.fy && has.years.includes(search.fy)
			? search.fy
			: has.thisFy;
	const wanted: Tab = linked ? "holdings" : (search.tab ?? "overview");
	const tab = tabsFor(fy, has.thisFy).includes(wanted) ? wanted : "overview";
	const who =
		search.who === EVERYONE
			? tab === "holdings"
				? EVERYONE
				: ME
			: search.who && has.people.includes(search.who)
				? search.who
				: ME;
	return { fy, tab, who };
}

/** Below this left after TDS, no advance tax is due. */
const ADVANCE_TAX_FROM = 10_000;

/** When what is left has to be paid; null when nothing is. The estimate can add a condition, never cancel a date. */
export function whenToPay(o: {
	left: number;
	likely: number | null;
	today: string;
	fy: string;
}): { tone: "due" | "late" | "small"; text: string; days?: number } | null {
	if (o.left < 1) return null;
	if (o.left < ADVANCE_TAX_FROM)
		return {
			tone: "small",
			text: "No advance tax needed under ₹10,000. Pay it when you file.",
		};
	const due = `${Number(o.fy.slice(2, 6)) + 1}-03-15`;
	if (o.today > due)
		return {
			tone: "late",
			text: "Was due 15 March. Pay it before 31 March to keep interest down.",
		};
	const doubtful = o.left - (o.likely ?? 0) < ADVANCE_TAX_FROM;
	return {
		tone: "due",
		text: doubtful
			? "By 15 March, if ₹10,000 or more is still left then"
			: "By 15 March",
		days: daysUntil(due, o.today),
	};
}

const toHundred = (n: number) => Math.round(n / 100) * 100;

/** The TDS that may still come and what it would leave, in round figures; null when it isn't worth a line. */
export function likelyBy(
	likely: number | null,
	left: number,
): { more: number; after: number } | null {
	const raw = Math.min(likely ?? 0, left);
	if (raw < 500) return null;
	const more = toHundred(raw);
	return { more, after: toHundred(Math.max(0, left - more)) };
}

export interface Cause {
	key: string;
	label: string;
	tax: number;
}
const TOP = 4;

/** Where the owner's tax comes from, most first. `total` also counts income that isn't in the holdings. */
export function causes(
	people: ForecastPerson[],
	total: number | null,
): Cause[] {
	const groups = taxGroups(taxedAsOwner(people)).filter((g) => g.tax >= 1);
	const rest = groups.slice(TOP);
	const sum = (gs: typeof groups) => gs.reduce((n, g) => n + g.tax, 0);
	const outside = total === null ? 0 : total - sum(groups);
	return [
		...groups
			.slice(0, TOP)
			.map((g) => ({ key: g.key, label: g.name, tax: g.tax })),
		...(rest.length > 0
			? [
					{
						key: "others",
						label: `${rest.length} other${rest.length === 1 ? "" : "s"}`,
						tax: sum(rest),
					},
				]
			: []),
		...(outside >= 1
			? [{ key: "outside", label: "Not in your holdings", tax: outside }]
			: []),
	];
}

/** What is left to settle in Checks. */
export function openItems(
	f: Pick<OfficialFigures, "payers" | "missing"> | null | undefined,
): { suggested: number; unmatched: number; missing: number; total: number } {
	const count = (status: string) =>
		f?.payers.filter((p) => p.status === status).length ?? 0;
	const suggested = count("suggested");
	const unmatched = count("unmatched");
	const missing = f?.missing.length ?? 0;
	return {
		suggested,
		unmatched,
		missing,
		total: suggested + unmatched + missing,
	};
}

/** Soonest to mature first; ones without a date last. */
export function byMaturity(holdings: ForecastHolding[]): ForecastHolding[] {
	return [...holdings].sort((a, b) =>
		(a.maturityDate ?? "9999").localeCompare(b.maturityDate ?? "9999"),
	);
}

const SOON_DAYS = 60;

/** Taxable holdings about to come free: the easy moment to put the money in another name. */
export function maturingSoon(
	holdings: ForecastHolding[],
	today: string,
): ForecastHolding[] {
	return byMaturity(holdings).filter((h) => {
		if (h.taxFree || !h.yearlyIncome || !h.maturityDate) return false;
		const days = daysUntil(h.maturityDate, today);
		return days >= 0 && days <= SOON_DAYS;
	});
}
