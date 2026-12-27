import type { AppDb, ControlDb } from "@money/db";
import {
	fyLabelForDate,
	type Investment,
	kpiTaxRate,
	type TaxForecast,
	taxForecast,
} from "@money/shared";
import { investmentToInr, listInvestments } from "./holdings";
import { loadRates } from "./routers/currency";
import { listPeople } from "./routers/people";
import {
	fyStartYear,
	type MyTax,
	resolveKpiTaxRate,
	resolveMyTax,
} from "./tax-profile";

/** What holdings cost in tax for this user: the forecast, and the rate the after-tax KPI takes off each one. */

interface UserContext {
	appDb: AppDb;
	controlDb: ControlDb;
	uid: string;
}

/** The forecast over every holding, whoever's, at today's values. `moves` tries other owners; nothing is saved. */
export async function loadForecast(
	context: UserContext,
	moves?: { holdingId: string; ownerId: string | null }[],
	today: string = new Date().toISOString().slice(0, 10),
): Promise<{ my: MyTax; forecast: TaxForecast }> {
	const [investments, people, rates, my] = await Promise.all([
		listInvestments(context.appDb),
		listPeople(context.appDb),
		loadRates(context.controlDb),
		resolveMyTax(context.appDb, context.uid, fyLabelForDate(today)),
	]);
	const forecast = taxForecast({
		investments: investments.map((i) => investmentToInr(i, rates)),
		people,
		me: my,
		rulesFy: my.rulesFy,
		fyStartYear: fyStartYear(my.currentFy),
		today,
		moves,
	});
	return { my, forecast };
}

/**
 * The after-tax rate for any one holding. Never fails for want of a forecast: coverage is the headline figure, so
 * then everyone's holdings are taxed at the owner's rate and the reason is logged.
 */
export async function loadHoldingTaxRate(
	context: UserContext,
): Promise<(inv: Investment) => number> {
	const [people, { rate: meRate }] = await Promise.all([
		listPeople(context.appDb),
		resolveKpiTaxRate(context.appDb, context.uid),
	]);
	let forecast: TaxForecast | null = null;
	// Only another person's holding needs it.
	if (people.length > 0) {
		try {
			({ forecast } = await loadForecast(context));
		} catch (e) {
			console.error("[tax] the forecast behind the after-tax KPI failed:", e);
		}
	}
	return (inv) => kpiTaxRate(inv, { people, meRate, forecast });
}
