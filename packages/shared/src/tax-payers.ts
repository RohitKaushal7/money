/**
 * Who paid what. The two lists of an AIS spell one payer differently and often hold the same income, and a payer
 * can use several TANs, so lines are brought together by payer before anything is added up.
 */

import type { TaxCategory, TaxLine } from "./tax-files";

const COMPANY_WORDS = new Set(["LIMITED", "LTD", "PRIVATE", "PVT", "THE"]);

/** A payer's name to compare by: upper case, without punctuation and company words. */
export function payerName(raw: string): string {
	const words = raw
		.toUpperCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim()
		.split(" ");
	const kept = words.filter((w) => !COMPANY_WORDS.has(w));
	return (kept.length > 0 ? kept : words).join(" ");
}

/**
 * Whether two {@link payerName}s are one payer: equal, or the whole shorter one, of two words or more, begins the
 * longer ("… SERVICES" and "… SERVICES M G ROAD"). A shared opening is not enough: merging two payers would hide
 * the smaller one's income.
 */
export function samePayer(a: string, b: string): boolean {
	if (a === b) return true;
	const [short, long] = a.length < b.length ? [a, b] : [b, a];
	return short.includes(" ") && long.startsWith(`${short} `);
}

export interface ReportedPayer {
	/** as the file has it, in the shortest form it uses */
	payer: string;
	names: string[];
	tans: string[];
	income: {
		category: TaxCategory;
		label: string | null;
		amount: number;
		tds: number;
		/** it was in both lists, and counted once */
		twice: boolean;
	}[];
	amount: number;
	tds: number;
	lastDate: string | null;
}

const byLength = (a: string, b: string) =>
	a.length - b.length || a.localeCompare(b);
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

/** Everyone who paid or withheld, the most income first. */
export function reportedPayers(lines: TaxLine[]): ReportedPayer[] {
	const groups: { lines: TaxLine[]; names: Set<string>; tans: Set<string> }[] =
		[];
	const relevant = lines
		.filter((l) => l.source !== "paid" && l.source !== "claimed")
		// Short names first, so a longer spelling finds the one it extends.
		.sort((a, b) => byLength(payerName(a.payer), payerName(b.payer)));
	for (const l of relevant) {
		const name = payerName(l.payer);
		const home =
			groups.find((g) => l.payerId !== null && g.tans.has(l.payerId)) ??
			groups.find((g) => [...g.names].some((n) => samePayer(n, name)));
		const group = home ?? { lines: [], names: new Set(), tans: new Set() };
		if (!home) groups.push(group);
		group.lines.push(l);
		group.names.add(name);
		if (l.payerId !== null) group.tans.add(l.payerId);
	}
	return groups
		.map((g) => {
			const kinds = Map.groupBy(
				g.lines,
				(l) => `${l.category}|${l.label ?? ""}`,
			);
			const income = [...kinds.values()].flatMap((of) => {
				const [first] = of;
				if (!first?.category) return [];
				const taxed = of.filter((l) => l.source !== "reported");
				const untaxed = of.filter((l) => l.source === "reported");
				return [
					{
						category: first.category,
						label: first.label,
						amount: Math.max(
							sum(taxed.map((l) => l.amount)),
							sum(untaxed.map((l) => l.amount)),
						),
						tds: sum(taxed.map((l) => l.tds)),
						twice: taxed.length > 0 && untaxed.length > 0,
					},
				];
			});
			const dates = g.lines.flatMap((l) => (l.date ? [l.date] : []));
			return {
				payer: g.lines.map((l) => l.payer).sort(byLength)[0] ?? "",
				names: [...g.names],
				tans: [...g.tans],
				income,
				amount: sum(income.map((i) => i.amount)),
				tds: sum(income.map((i) => i.tds)),
				lastDate: dates.sort().at(-1) ?? null,
			};
		})
		.sort((a, b) => b.amount - a.amount || a.payer.localeCompare(b.payer));
}

/** Words half the lenders in the country share, which say nothing about which one it is. */
const GENERIC = new Set([
	...COMPANY_WORDS,
	"FINANCE",
	"FINANCIAL",
	"FINSERV",
	"FINCORP",
	"FINTECH",
	"CAPITAL",
	"CREDIT",
	"SERVICES",
	"SERVICE",
	"BANK",
	"BOND",
	"BONDS",
	"POOL",
	"TRUST",
	"INDIA",
	"INDIAN",
	"HOUSING",
	"MICROFIN",
	"MICROFINANCE",
	"INVESTMENT",
	"INVESTMENTS",
	"SMALL",
	"FIXED",
	"DEPOSIT",
	"SAVINGS",
	"FUND",
	"MUTUAL",
	"SERIES",
]);
const MIN_WORD = 4;

function telling(name: string): string[] {
	return payerName(name)
		.split(" ")
		.filter((w) => w.length >= MIN_WORD && !GENERIC.has(w));
}

/** A name's opening words run together, one more each time: "MONEY", "MONEYFOXX", "MONEYFOXXFINANCE". */
function together(name: string): string[] {
	let run = "";
	return payerName(name)
		.split(" ")
		.map((w) => {
			run += w;
			return run;
		})
		.slice(1);
}

/**
 * The holdings a payer may be, for the owner to confirm: ones sharing a word that says something, whether it is
 * written joined or apart ("MONEY FOXX" and "MoneyFoxx").
 */
export function suggestHoldings(
	payer: string,
	holdings: { id: string; name: string }[],
): string[] {
	const words = telling(payer);
	const run = together(payer);
	return holdings
		.filter((h) => {
			const theirs = telling(h.name);
			return (
				words.some((w) => theirs.includes(w) || together(h.name).includes(w)) ||
				theirs.some((w) => run.includes(w))
			);
		})
		.map((h) => h.id);
}
