import type { ForecastHolding, ForecastPerson } from "@money/shared";

/** Shaping the tax forecast for the Tax page. */

export interface TaxGroup {
	key: string;
	name: string;
	/** false = a holding on its own */
	grouped: boolean;
	income: number;
	tax: number;
	holdings: ForecastHolding[];
}

/** Everything whose tax is the owner's: their own, plus what a spouse or child holds that the law adds back. */
export function taxedAsOwner(people: ForecastPerson[]): ForecastHolding[] {
	return people.flatMap((p) =>
		p.id === null ? p.holdings : p.holdings.filter((h) => h.clubbed),
	);
}

/** Taxable holdings under their plan groups, the most tax first at both levels. */
export function taxGroups(holdings: ForecastHolding[]): TaxGroup[] {
	const groups = new Map<string, TaxGroup>();
	for (const h of holdings) {
		if (h.taxFree || h.yearlyIncome === null) continue;
		const key = h.group ? `g:${h.group}` : h.id;
		const g = groups.get(key) ?? {
			key,
			name: h.group ?? h.name,
			grouped: h.group !== null,
			income: 0,
			tax: 0,
			holdings: [],
		};
		g.income += h.yearlyIncome;
		g.tax += h.tax ?? 0;
		g.holdings.push(h);
		groups.set(key, g);
	}
	const income = (h: ForecastHolding) => h.yearlyIncome ?? 0;
	return [...groups.values()]
		.map((g) => ({
			...g,
			holdings: [...g.holdings].sort((a, b) => income(b) - income(a)),
		}))
		.sort((a, b) => b.tax - a.tax || b.income - a.income);
}

export interface RoomState {
	/** clear = no tax and TDS can be stopped; refund = no tax, but TDS comes back only through a return */
	stage: "clear" | "refund" | "taxed";
	/** the limit that matters at this stage */
	limit: number;
	left: number;
	/** 0–1, how much of it is used */
	filled: number;
	/** they earn enough to have to file a return */
	mustFile: boolean;
}

export function roomState(p: ForecastPerson): RoomState | null {
	if (!p.room) return null;
	const { noTds, noTax, returnAbove } = p.room;
	const clear = p.taxable <= noTds.limit;
	const room = clear ? noTds : noTax;
	return {
		stage: clear ? "clear" : p.taxable <= noTax.limit ? "refund" : "taxed",
		limit: room.limit,
		left: room.left,
		filled: room.limit > 0 ? Math.min(1, p.taxable / room.limit) : 1,
		mustFile: p.taxable > returnAbove,
	};
}
