import { isCounted, type Person, type PersonRelation, taxedAs } from "./people";
import { isLive, isMatured, monthlyReturn } from "./plan";
import {
	compareRegimes,
	computeRegime,
	type Regime,
	type TaxInputs,
	ZERO_CG,
	ZERO_DEDUCTIONS,
} from "./tax";
import { taxYear } from "./tax-reference";
import type { Investment, InvestmentType } from "./types";

/**
 * What the holdings cost in tax, holding by holding and person by person (ADR-0019). It is a full year at
 * today's holdings: a figure to plan with, not the tax due for the year so far. Only income-class holdings have
 * one; gains on growth holdings are taxed when sold.
 */

export interface ForecastHolding {
	id: string;
	name: string;
	type: InvestmentType;
	group: string | null;
	value: number;
	status: "live" | "matured" | "inactive";
	maturityDate?: string;
	countsInPlan: boolean;
	taxFree: boolean;
	/** in someone else's name but taxed as the owner's */
	clubbed: boolean;
	/** null when it has no forecast: growth, matured or inactive */
	yearlyIncome: number | null;
	tax: number | null;
}

export interface Room {
	limit: number;
	left: number;
}

export interface ForecastPerson {
	/** null = the app's owner */
	id: string | null;
	name: string | null;
	relation?: PersonRelation;
	panMasked?: string;
	birthYear?: number;
	/** yearly income and tax that fall on this person, whoever's name the holding is in */
	taxable: number;
	taxFree: number;
	tax: number;
	/** tax ÷ taxable; 0 when there is nothing to tax */
	rate: number;
	/** how much more they could earn; null for the owner, whose salary uses it up */
	room: {
		/** up to here Form 121 stops TDS */
		noTds: Room;
		/** up to here no tax is due, though TDS may be cut and come back through a return */
		noTax: Room;
		/** income above this means filing a return, even with no tax due */
		returnAbove: number;
	} | null;
	/** every holding in this person's name */
	holdings: ForecastHolding[];
}

export interface TaxForecast {
	people: ForecastPerson[];
	/** what the holdings add to everyone's tax */
	totalTax: number;
	/**
	 * Everyone's whole tax, the owner's salary included. Compare two forecasts on this: moving a holding can change
	 * which regime is cheaper for the owner, and then `totalTax` is measured from a different starting point.
	 */
	wholeTax: number;
}

/** A holding's taxable-or-not income over a full year; null when it has none to forecast. */
export function forecastIncome(inv: Investment, today: string): number | null {
	return inv.incomeClass === "income" && isLive(inv, today)
		? monthlyReturn(inv) * 12
		: null;
}

/**
 * What `taxable` other income costs the owner on top of the salary and gains, under one regime: `added` is its own
 * share, `whole` the entire tax.
 */
export function addedTax(
	me: { inputs: TaxInputs; regime: Regime | null },
	taxable: number,
	rulesFy: string,
): { added: number; whole: number } {
	const earning = { ...me.inputs, otherIncome: taxable };
	const regime = me.regime ?? compareRegimes(earning, rulesFy).recommended;
	const whole = computeRegime(earning, regime, rulesFy).totalTax;
	const without = { ...earning, otherIncome: 0 };
	return {
		added: whole - computeRegime(without, regime, rulesFy).totalTax,
		whole,
	};
}

/** The age from which Form 121 needs only that no tax is due. */
const SENIOR_AGE = 60;

export function taxForecast(input: {
	/** everyone's, in INR, with pre-tax rates */
	investments: Investment[];
	people: Person[];
	/** the owner's own position; its `otherIncome` is replaced by the holdings' income */
	me: { inputs: TaxInputs; regime: Regime | null };
	/** the year whose tax rules apply */
	rulesFy: string;
	/** the calendar year the current FY starts in, for ages */
	fyStartYear: number;
	/** YYYY-MM-DD */
	today: string;
	/** "what if this were in someone else's name": `ownerId` null = the owner's */
	moves?: { holdingId: string; ownerId: string | null }[];
}): TaxForecast {
	const { people, rulesFy, today } = input;
	const moved = new Map(input.moves?.map((m) => [m.holdingId, m.ownerId]));
	const holdings = input.investments.map((inv) => {
		const to = moved.get(inv.id);
		return to === undefined ? inv : { ...inv, ownerId: to ?? undefined };
	});

	const rows = holdings.map((inv) => ({
		inv,
		payer: taxedAs(inv, people),
		income: forecastIncome(inv, today),
	}));
	const incomeOf = (payer: string | null, taxFree: boolean) =>
		rows.reduce(
			(sum, r) =>
				r.payer === payer && !!r.inv.taxFree === taxFree
					? sum + (r.income ?? 0)
					: sum,
			0,
		);

	/** `added` is what the holdings cost; `whole` is the payer's entire tax. */
	const taxOf = (
		payer: string | null,
		taxable: number,
	): { added: number; whole: number } => {
		if (payer !== null) {
			const { totalTax } = computeRegime(
				{
					salary: 0,
					otherIncome: taxable,
					capitalGains: ZERO_CG,
					deductions: ZERO_DEDUCTIONS,
				},
				"new",
				rulesFy,
			);
			return { added: totalTax, whole: totalTax };
		}
		return addedTax(input.me, taxable, rulesFy);
	};

	const known = new Set(people.map((p) => p.id));
	const lost = [
		...new Set(
			holdings.flatMap((h) =>
				h.ownerId != null && !known.has(h.ownerId) ? [h.ownerId] : [],
			),
		),
	];
	const everyone: (Partial<Omit<Person, "id" | "name">> & {
		id: string | null;
		name: string | null;
	})[] = [
		{ id: null, name: null },
		...people,
		...lost.map((id) => ({ id, name: "Unknown person" })),
	];

	const totals = new Map<
		string | null,
		{ taxable: number; tax: number; whole: number }
	>(
		everyone.map((p) => {
			const taxable = incomeOf(p.id, false);
			const { added, whole } = taxOf(p.id, taxable);
			return [p.id, { taxable, tax: added, whole }];
		}),
	);

	const { slabs, rebateUpTo } = taxYear(rulesFy).newRegime;
	const nilSlab = slabs[0]?.upTo ?? 0;
	const roomFor = (birthYear: number | undefined, taxable: number) => {
		const senior =
			birthYear != null && birthYear + SENIOR_AGE <= input.fyStartYear;
		const room = (limit: number): Room => ({
			limit,
			left: Math.max(0, limit - taxable),
		});
		return {
			noTds: room(senior ? rebateUpTo : nilSlab),
			noTax: room(rebateUpTo),
			returnAbove: nilSlab,
		};
	};

	const toRow = ({ inv, payer, income }: (typeof rows)[number]) => {
		const theirs = totals.get(payer);
		let tax: number | null = null;
		if (income !== null) {
			tax =
				inv.taxFree || !theirs?.taxable
					? 0
					: (theirs.tax * income) / theirs.taxable;
		}
		const status: ForecastHolding["status"] =
			inv.active === false
				? "inactive"
				: isMatured(inv, today)
					? "matured"
					: "live";
		return {
			id: inv.id,
			name: inv.name,
			type: inv.type,
			group: inv.group ?? null,
			value: inv.currentValue ?? inv.principal ?? 0,
			status,
			maturityDate: inv.maturityDate,
			countsInPlan: isCounted(inv),
			taxFree: !!inv.taxFree,
			clubbed: inv.ownerId != null && payer === null,
			yearlyIncome: income,
			tax,
		};
	};

	const result = everyone.map((p): ForecastPerson => {
		const { taxable, tax } = totals.get(p.id) ?? { taxable: 0, tax: 0 };
		return {
			id: p.id,
			name: p.name,
			relation: p.relation,
			panMasked: p.panMasked,
			birthYear: p.birthYear,
			taxable,
			taxFree: incomeOf(p.id, true),
			tax,
			rate: taxable > 0 ? tax / taxable : 0,
			room: p.id === null ? null : roomFor(p.birthYear, taxable),
			holdings: rows.filter((r) => (r.inv.ownerId ?? null) === p.id).map(toRow),
		};
	});
	return {
		people: result,
		totalTax: result.reduce((sum, p) => sum + p.tax, 0),
		wholeTax: [...totals.values()].reduce((sum, t) => sum + t.whole, 0),
	};
}

/**
 * The rate the after-tax KPI takes off a holding's return. Another person's is what they really pay: their tax
 * over their taxable income, nil while they owe nothing. When that can't be known the owner's own rate stands in,
 * so coverage is never flattered by a failure.
 */
export function kpiTaxRate(
	inv: Investment,
	ctx: { people: Person[]; meRate: number; forecast: TaxForecast | null },
): number {
	if (inv.taxFree) return 0;
	const payer = taxedAs(inv, ctx.people);
	if (payer === null || !ctx.people.some((p) => p.id === payer))
		return ctx.meRate;
	return ctx.forecast?.people.find((p) => p.id === payer)?.rate ?? ctx.meRate;
}
