/**
 * Reading what the tax department publishes about someone: the AIS (what payers reported) and a filed ITR-2. Out of
 * files full of addresses, phone numbers and accounts come the few lines worth keeping (ADR-0021). A shape it
 * doesn't know is refused in words, never guessed at.
 */

import { isISODate } from "./dates";
import { fyLabel } from "./fy";
import { normalizePan } from "./people";

export const TAX_CATEGORIES = [
	"salary",
	"deposit",
	"interest",
	"savings",
	"trust",
	"business_trust",
	"dividend",
	"commission",
	"other",
	"tcs",
] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

/** Income that a holding in the app could be the source of. */
export const INTEREST_CATEGORIES: readonly TaxCategory[] = [
	"deposit",
	"interest",
	"savings",
	"trust",
];

export const TAX_LINE_SOURCES = [
	"tds",
	"tcs",
	"reported",
	"paid",
	"claimed",
] as const;

export interface TaxLine {
	/**
	 * tds = income with tax deducted; tcs = tax collected on a purchase; reported = income a payer reported after
	 * the year; paid = tax the person paid; claimed = TDS claimed in a return
	 */
	source: (typeof TAX_LINE_SOURCES)[number];
	/** null for tax paid, and for what a return doesn't say */
	category: TaxCategory | null;
	/** the file's own name for it, when the category doesn't say enough */
	label: string | null;
	payer: string;
	/** the payer's TAN; null where the file has another kind of id */
	payerId: string | null;
	amount: number;
	tds: number;
	/** YYYY-MM-DD */
	date: string | null;
	/** the year a tax payment is for, often not the file's own */
	forFy: string | null;
}

export interface ItrFigures {
	totalIncome: number;
	salary: number;
	interest: number;
	dividends: number;
	/** the year's tax, before interest for paying late */
	tax: number;
	interestCharged: number;
	/** TDS and TCS */
	tds: number;
	/** advance and self-assessment tax paid before filing */
	taxPaid: number;
	/** what was left to pay on filing; negative = a refund */
	balance: number;
	regime: "old" | "new";
}

interface TaxFileBase {
	fy: string;
	pan: string;
	/** when it was made; YYYY-MM-DD */
	fileDate: string | null;
	lines: TaxLine[];
}
export interface AisFile extends TaxFileBase {
	kind: "ais";
	/** the last payment with tax deducted that it knows of */
	reportedTo: string | null;
	/** left out on purpose, by the file's own names */
	skipped: { name: string; count: number }[];
	/** totals and rows that don't say whether they still stand */
	unread: { name: string; amount: number }[];
}
export interface ItrFile extends TaxFileBase {
	kind: "itr";
	figures: ItrFigures;
}
export type ReadResult<T> =
	| { ok: true; file: T }
	| { ok: false; reason: string };

const FIRST_FY = 2025;
const NOT_AIS = "This isn't an AIS file the app can read.";
const NOT_ITR = "This isn't an ITR file the app can read.";

/** AIS category codes. Section numbers changed with the 2025 Act; these didn't. */
const CATEGORY_OF: Record<string, TaxCategory> = {
	SAL: "salary",
	IND: "deposit",
	ITO: "interest",
	INS: "savings",
	SCT: "trust",
	IDB: "business_trust",
	DIV: "dividend",
	BRC: "commission",
};
/** What the list of untaxed reports is read for; its share sales, purchases and the like are not. */
const REPORTED_CATEGORIES: readonly TaxCategory[] = [
	...INTEREST_CATEGORIES,
	"dividend",
];

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
	v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/** "1,23,456.00" → 123456; anything that isn't a figure is 0. */
const amountOf = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(text(v).replace(/,/g, "") || 0);
	return Number.isFinite(n) ? n : 0;
};
const MONTHS = "janfebmaraprmayjunjulaugsepoctnovdec";

/** "30/06/2026" or "27-Dec-2026" → YYYY-MM-DD; null when it isn't a real day. */
function dateOf(v: unknown): string | null {
	const m = /^(\d{2})[/-](\d{2}|[A-Za-z]{3})[/-](\d{4})$/.exec(text(v));
	if (!m) return null;
	const [, d, mon = "", y] = m;
	const month = /^\d/.test(mon)
		? mon
		: String(MONTHS.indexOf(mon.toLowerCase()) / 3 + 1).padStart(2, "0");
	const iso = `${y}-${month}-${d}`;
	return isISODate(iso) ? iso : null;
}

/** A company's tax-deduction number. A person who deducts tax may go by their PAN instead, which isn't kept. */
export const TAN = /^[A-Z]{4}\d{5}[A-Z]$/;
const tanOf = (v: unknown): string | null =>
	TAN.test(text(v)) ? text(v) : null;

/** "2026-27" → the calendar year it starts in. */
function startOf(year: unknown): number | null {
	const m = /^(\d{4})-\d{2}$/.exec(text(year));
	return m ? Number(m[1]) : null;
}

function tooOld(start: number): { ok: false; reason: string } | null {
	return start < FIRST_FY
		? {
				ok: false,
				reason: `That file is for ${fyLabel(start)}. The app goes back to ${fyLabel(FIRST_FY)}.`,
			}
		: null;
}

/** "ALPHA (INDIA) LIMITED (ABCD01234E)" → without the id at its end. */
const nameOf = (source: unknown) =>
	text(source)
		.replace(/\s*\([^()]*\)$/, "")
		.trim();

/** An element's rows by field name. Rows carry more cells than there are labels; the extra ones are internal. */
function rowsOf(element: Json): Json[] {
	const l1 = obj(element.l1);
	const fields = list(l1.columnLabel).map((c) => text(obj(c).field));
	return list(l1.columnData).map((row) =>
		Object.fromEntries(fields.map((f, i) => [f, list(row)[i]])),
	);
}

export function readAis(json: unknown): ReadResult<AisFile> {
	const file = obj(json);
	const start = startOf(list(obj(file.header).columnData)[0]);
	const pan = normalizePan(text(obj(file.metadata).loggedInPan));
	const sections = list(obj(file.partB).sections).map(obj);
	if (start === null || pan === null || sections.length === 0)
		return { ok: false, reason: NOT_AIS };
	const old = tooOld(start);
	if (old) return old;

	const lines: TaxLine[] = [];
	const skipped = new Map<string, number>();
	const unread: AisFile["unread"] = [];
	for (const section of sections) {
		const key = text(section.sectionKey);
		for (const element of list(section.elements).map(obj)) {
			if (key === "paymentOfTaxes") {
				lines.push(...paymentsOf(element));
				continue;
			}
			if (key !== "tdsTcs" && key !== "sft") continue;
			const summary = list(list(obj(element.l2).columnData)[0]);
			if (summary.length === 0) continue;
			const name = text(summary[0]) || text(element.title);
			const payer = nameOf(summary[3]);
			const known = CATEGORY_OF[text(summary[6])];
			const rows = rowsOf(element);
			if (rows.length === 0) {
				const amount = amountOf(summary[5]);
				if (amount > 0) unread.push({ name: payer || name, amount });
				continue;
			}
			const active = rows.filter((r) => text(r.status) === "Active");
			const unclear = rows.filter(
				(r) => !["Active", "Inactive"].includes(text(r.status)),
			);
			if (key === "sft" && !(known && REPORTED_CATEGORIES.includes(known))) {
				if (active.length > 0)
					skipped.set(name, (skipped.get(name) ?? 0) + active.length);
				continue;
			}
			if (unclear.length > 0)
				unread.push({
					name: payer || name,
					amount: unclear.reduce((n, r) => n + amountOf(r.amtPaid), 0),
				});
			const collected = text(summary[1]).startsWith("TCS");
			for (const r of active)
				lines.push({
					source: key === "sft" ? "reported" : collected ? "tcs" : "tds",
					category: collected ? "tcs" : (known ?? "other"),
					label: collected || !known ? name : null,
					payer,
					payerId: key === "sft" ? null : tanOf(element.infoSrcId),
					amount: collected ? 0 : amountOf(r.amtPaid),
					tds: key === "sft" ? 0 : amountOf(r.amountDeducted),
					date: key === "sft" ? null : dateOf(r.transactionDate),
					forFy: null,
				});
		}
	}
	const dates = lines.flatMap((l) =>
		l.source === "tds" && l.date ? [l.date] : [],
	);
	return {
		ok: true,
		file: {
			kind: "ais",
			fy: fyLabel(start),
			pan,
			fileDate: dateOf(obj(file.metadata).downloadDate),
			reportedTo: dates.sort().at(-1) ?? null,
			lines,
			skipped: [...skipped].map(([name, count]) => ({ name, count })),
			unread,
		},
	};
}

/** Tax the person paid themselves. Each row names the year it is for. */
function paymentsOf(element: Json): TaxLine[] {
	const labels = list(element.columnLabel).map(text);
	const at = (row: unknown, label: string) =>
		list(row)[labels.findIndex((l) => l.startsWith(label))];
	return list(element.columnData).flatMap((row): TaxLine[] => {
		const start = startOf(at(row, "Financial Year") ?? at(row, "Tax Year"));
		const amount = amountOf(at(row, "Total"));
		if (start === null || amount <= 0) return [];
		return [
			{
				source: "paid",
				category: null,
				label: text(at(row, "Minor Head")) || null,
				payer: "",
				payerId: null,
				amount,
				tds: 0,
				date: dateOf(at(row, "Date Of Deposit")),
				forFy: fyLabel(start),
			},
		];
	});
}

export function readItr(json: unknown): ReadResult<ItrFile> {
	const forms = obj(obj(json).ITR);
	const form = obj(forms.ITR2);
	if (Object.keys(form).length === 0) {
		const other = /^ITR(\d)$/.exec(Object.keys(forms)[0] ?? "")?.[1];
		return {
			ok: false,
			reason: other
				? `Only ITR-2 returns can be read so far. This is ITR-${other}.`
				: NOT_ITR,
		};
	}
	const general = obj(form.PartA_GEN1);
	const pan = normalizePan(text(obj(general.PersonalInfo).PAN));
	const assessed = Number(obj(form.Form_ITR2).AssessmentYear);
	const income = obj(form["PartB-TI"]);
	const computed = obj(form.PartB_TTI);
	const liability = obj(computed.ComputationOfTaxLiability);
	if (
		pan === null ||
		!Number.isInteger(assessed) ||
		!("TotalIncome" in income) ||
		!("NetTaxLiability" in liability)
	)
		return { ok: false, reason: NOT_ITR };
	// The assessment year is the one after the income's.
	const old = tooOld(assessed - 1);
	if (old) return old;

	const paid = obj(computed.TaxPaid);
	const taxes = obj(paid.TaxesPaid);
	const otherSources = obj(obj(form.ScheduleOS).IncOthThanOwnRaceHorse);
	const made = text(obj(form.CreationInfo).JSONCreationDate);
	const claim = (o: Partial<TaxLine>): TaxLine => ({
		source: "claimed",
		category: null,
		label: null,
		payer: "",
		payerId: null,
		amount: 0,
		tds: 0,
		date: null,
		forFy: null,
		...o,
	});
	return {
		ok: true,
		file: {
			kind: "itr",
			fy: fyLabel(assessed - 1),
			pan,
			fileDate: isISODate(made) ? made : null,
			figures: {
				totalIncome: amountOf(income.TotalIncome),
				salary: amountOf(obj(form.ScheduleS).TotalGrossSalary),
				interest: amountOf(otherSources.InterestGross),
				dividends: amountOf(otherSources.DividendGross),
				tax: amountOf(liability.NetTaxLiability),
				interestCharged: amountOf(obj(liability.IntrstPay).TotalIntrstPay),
				tds: amountOf(taxes.TDS) + amountOf(taxes.TCS),
				taxPaid: amountOf(taxes.AdvanceTax) + amountOf(taxes.SelfAssessmentTax),
				balance:
					amountOf(paid.BalTaxPayable) -
					amountOf(obj(computed.Refund).RefundDue),
				regime:
					text(obj(general.FilingStatus).OptOutNewTaxRegime) === "Y"
						? "old"
						: "new",
			},
			lines: [
				...list(obj(form.ScheduleTDS1).TDSonSalary)
					.map(obj)
					.map((r) => {
						const employer = obj(r.EmployerOrDeductorOrCollectDetl);
						return claim({
							category: "salary",
							payer: text(employer.EmployerOrDeductorOrCollecterName),
							payerId: tanOf(employer.TAN),
							amount: amountOf(r.IncChrgSal),
							tds: amountOf(r.TotalTDSSal),
						});
					}),
				...list(obj(form.ScheduleTDS2).TDSOthThanSalaryDtls)
					.map(obj)
					.map((r) =>
						claim({
							payerId: tanOf(r.TANOfDeductor),
							amount: amountOf(r.GrossAmount),
							tds: amountOf(obj(r.TaxDeductCreditDtls).TaxClaimedOwnHands),
						}),
					),
			],
		},
	};
}
