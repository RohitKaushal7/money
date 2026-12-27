import { type AppDb, investments } from "@money/db";
import { type Investment, isCounted, type RateMap, toInr } from "@money/shared";

/**
 * Loading holdings. A holding can be in another person's name, or be someone else's money altogether (ADR-0019),
 * so a feature picks the loader that says which ones it means instead of filtering for itself.
 */

type InvestmentRow = typeof investments.$inferSelect;

export function toInvestment(r: InvestmentRow): Investment {
	return {
		id: String(r.id),
		name: r.name,
		type: r.type as Investment["type"],
		incomeClass: r.incomeClass as Investment["incomeClass"],
		valuationSource: r.valuationSource as Investment["valuationSource"],
		isPassiveIncomeSource: r.isPassiveIncomeSource,
		active: r.active,
		platform: r.platform ?? undefined,
		group: r.group ?? undefined,
		payout: (r.payout as Investment["payout"]) ?? undefined,
		principal: r.principal ?? undefined,
		annualRate: r.annualRate ?? undefined,
		expectedMonthlyInterest: r.expectedMonthlyInterest ?? undefined,
		interestCadence:
			(r.interestCadence as Investment["interestCadence"]) ?? undefined,
		principalCadence:
			(r.principalCadence as Investment["principalCadence"]) ?? undefined,
		startDate: r.startDate ?? undefined,
		maturityDate: r.maturityDate ?? undefined,
		actionOnMaturity:
			(r.actionOnMaturity as Investment["actionOnMaturity"]) ?? undefined,
		currentValue: r.currentValue ?? undefined,
		currency: r.currency,
		status: (r.status as Investment["status"]) ?? undefined,
		ownerId: r.ownerId != null ? String(r.ownerId) : undefined,
		taxFree: r.taxFree,
		countsInPlan: r.countsInPlan,
		notes: r.notes ?? undefined,
		color: r.color ?? undefined,
	};
}

/** A copy with every monetary field normalised to INR — for the currency-agnostic aggregate compute. */
export function investmentToInr(inv: Investment, rates: RateMap): Investment {
	const cur = inv.currency;
	return {
		...inv,
		currency: "INR",
		principal:
			inv.principal != null ? toInr(inv.principal, cur, rates) : inv.principal,
		currentValue:
			inv.currentValue != null
				? toInr(inv.currentValue, cur, rates)
				: inv.currentValue,
		expectedMonthlyInterest:
			inv.expectedMonthlyInterest != null
				? toInr(inv.expectedMonthlyInterest, cur, rates)
				: inv.expectedMonthlyInterest,
	};
}

/** Every holding, whoever's: for lists, exports and tax. */
export async function listInvestments(appDb: AppDb): Promise<Investment[]> {
	const rows = await appDb.select().from(investments);
	return rows.map(toInvestment);
}

/** What the owner's plan is made of: coverage, wealth, and everything worked out from them. */
export async function listCountedInvestments(
	appDb: AppDb,
): Promise<Investment[]> {
	return (await listInvestments(appDb)).filter(isCounted);
}

/** What is in the owner's own name, so pays into the owner's own bank account. */
export async function listOwnInvestments(appDb: AppDb): Promise<Investment[]> {
	return (await listInvestments(appDb)).filter((i) => i.ownerId == null);
}
