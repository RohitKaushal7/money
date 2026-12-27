import { type AppDb, settings, taxProfiles } from "@money/db";
import {
	type CapitalGains,
	compareRegimes,
	type Deductions,
	fyBounds,
	fyLabelFor,
	hraExemption,
	marginalRate,
	type Regime,
	TAX_YEARS,
	type TaxInputs,
} from "@money/shared";
import { ORPCError } from "@orpc/server";
import { desc, eq, lte } from "drizzle-orm";
import { analyticsReady, withReader } from "./analytics";

/** The owner's saved tax profile, and the rates and position worked out from it. */

export const AFTER_TAX_KEY = "after_tax_kpi";
export const RATE_OVERRIDE_KEY = "marginal_rate_override";
const DEFAULT_MARGINAL_RATE = 0.312;

const ZERO_CG: CapitalGains = {
	equityStcg: 0,
	equityLtcg: 0,
	crypto: 0,
	otherStcg: 0,
	otherLtcg: 0,
};
const ZERO_DED: Deductions = { s80c: 0, s80d: 0, s80tta: 0, s80dd: 0, hra: 0 };

export const FY_LABEL = /^FY(\d{4})-\d{2}$/;

/** Start calendar year of a "FY2025-26" label. */
export function fyStartYear(fy: string): number {
	const m = FY_LABEL.exec(fy);
	if (!m) {
		throw new ORPCError("BAD_REQUEST", {
			message: `Bad financial-year label "${fy}"; use one like "FY2025-26"`,
		});
	}
	return Number(m[1]);
}

/** The FY label for today (server clock). */
export function currentFy(): string {
	const now = new Date();
	return fyLabelFor(now.getFullYear(), now.getMonth() + 1);
}

type ProfileRow = typeof taxProfiles.$inferSelect;

/** Assemble compute inputs from a stored profile + ledger rent (for HRA). */
export function toInputs(
	row: ProfileRow | undefined,
	ledgerRent: number,
): TaxInputs {
	const cg = {
		...ZERO_CG,
		...((row?.capitalGains as Partial<CapitalGains>) ?? {}),
	};
	const storedDed = (row?.deductions as Partial<Deductions>) ?? {};
	const hra = hraExemption({
		basic: row?.basicSalary ?? 0,
		hraReceived: row?.hraReceived ?? 0,
		// manual override wins; fall back to the ledger-derived rent when unset
		rentPaid: row?.rentPaid ?? ledgerRent,
		metro: row?.metro ?? false,
	});
	return {
		salary: row?.salaryIncome ?? 0,
		otherIncome: row?.otherIncome ?? 0,
		capitalGains: cg,
		deductions: { ...ZERO_DED, ...storedDed, hra },
	};
}

/** Σ taxable passive income + Σ salary/rent over an FY's Apr–Mar window (DuckDB, read-only). */
export async function ledgerIncome(
	fy: string,
	uid: string,
): Promise<{ passive: number; salary: number; rent: number }> {
	if (!analyticsReady(uid)) return { passive: 0, salary: 0, rent: 0 };
	const { start, endExclusive } = fyBounds(fyStartYear(fy));
	return withReader(uid, async (reader) => {
		// taxable-passive is attribute-driven: kind = passive_income AND the category is flagged taxable,
		// so a user-added income category counts automatically (spec 2026-07-21 §6). salary/rent stay system keys.
		const [row] = await reader.query<{
			passive: number;
			salary: number;
			rent: number;
		}>(
			`SELECT
				CAST(COALESCE(SUM(CASE WHEN s.kind = 'passive_income' AND c.taxable THEN s.amount ELSE 0 END), 0) AS DOUBLE) AS passive,
				CAST(COALESCE(SUM(CASE WHEN s.category_key = 'salary' THEN s.amount ELSE 0 END), 0) AS DOUBLE) AS salary,
				CAST(COALESCE(SUM(CASE WHEN s.category_key = 'rent' THEN s.amount ELSE 0 END), 0) AS DOUBLE) AS rent
			FROM transaction_splits s
			JOIN transactions t ON t.txn_id = s.txn_id
			LEFT JOIN categories c ON c.key = s.category_key
			WHERE t.txn_date >= ? AND t.txn_date < ?`,
			[start, endExclusive],
		);
		return {
			passive: Math.abs(row?.passive ?? 0),
			salary: Math.abs(row?.salary ?? 0),
			rent: Math.abs(row?.rent ?? 0),
		};
	});
}

export async function loadProfile(
	fy: string,
	appDb: AppDb,
): Promise<ProfileRow | undefined> {
	const [row] = await appDb
		.select()
		.from(taxProfiles)
		.where(eq(taxProfiles.fy, fy));
	return row;
}

/** The most recent profile saved up to `current`: the current FY's once there is one. */
async function latestProfile(
	appDb: AppDb,
	current: string,
): Promise<ProfileRow | undefined> {
	const [row] = await appDb
		.select()
		.from(taxProfiles)
		.where(lte(taxProfiles.fy, current))
		.orderBy(desc(taxProfiles.fy))
		.limit(1);
	return row;
}

/** The FY whose rules to use now: the current one's, or the latest that has rules until those are added. */
export function rulesFyFor(current: string): string | undefined {
	return current in TAX_YEARS ? current : Object.keys(TAX_YEARS).sort().at(-1);
}

/** A saved profile as inputs, its rent from the statements unless typed. */
async function inputsOf(
	row: ProfileRow | undefined,
	uid: string,
): Promise<TaxInputs> {
	let rent = 0;
	// Only the HRA exemption needs the statements; without them the rest still stands.
	if (row && row.rentPaid == null) {
		try {
			({ rent } = await ledgerIncome(row.fy, uid));
		} catch (e) {
			console.error("[tax] reading rent from statements failed:", e);
		}
	}
	return toInputs(row, rent);
}

/** What was saved for one year and no other: for a year that has ended, another year's gains or regime are wrong. */
export async function loadYearTax(
	appDb: AppDb,
	uid: string,
	fy: string,
): Promise<{ inputs: TaxInputs; regime: Regime | null }> {
	const row = await loadProfile(fy, appDb);
	return {
		inputs: await inputsOf(row, uid),
		regime: (row?.regimeChoice as Regime | null) ?? null,
	};
}

/** The owner's own tax position, for working out what their holdings add to it. */
export interface MyTax {
	inputs: TaxInputs;
	/** the regime they chose, or null to use the cheaper one */
	regime: Regime | null;
	/** null when no salary is saved, or 0: then what holdings cost in tax can't really be known */
	salary: number | null;
	profileFy: string | null;
	rulesFy: string;
	currentFy: string;
}

/**
 * The owner's position from the same profile and rules as the after-tax KPI, so each 1 April neither zeroes the
 * salary nor leaves the page without rules. `current` is for tests.
 */
export async function resolveMyTax(
	appDb: AppDb,
	uid: string,
	current: string = currentFy(),
): Promise<MyTax> {
	const rulesFy = rulesFyFor(current);
	if (!rulesFy) throw new Error("no tax rules at all");
	const row = await latestProfile(appDb, current);
	return {
		inputs: await inputsOf(row, uid),
		regime: (row?.regimeChoice as Regime | null) ?? null,
		salary: row?.salaryIncome || null,
		profileFy: row?.fy ?? null,
		rulesFy,
		currentFy: current,
	};
}

/** The after-tax KPI's marginal rate, and where it came from. */
export interface KpiTaxRate {
	/** A fraction: 0.312 = 31.2%. */
	rate: number;
	/**
	 * `override`: the owner's manual rate; `profile`: computed from a saved tax profile; `default`: 31.2%, as no
	 * profile is saved; `fallback`: 31.2% for now, as computing it from the profile failed (e.g. a DuckDB read
	 * during an import) — logged, and it recovers on the next read once the computation succeeds.
	 */
	source: "override" | "profile" | "default" | "fallback";
	/** The FY of the profile the rate was computed from (`profile`), or that failed to compute (`fallback`, when known). */
	profileFy: string | null;
	/** The FY whose tax rules computed it (`profile` only): the current FY's, or the latest year's that has rules. */
	rulesFy: string | null;
	/** The FY today falls in (server clock). */
	currentFy: string;
}

/**
 * The marginal rate the after-tax KPI uses. An explicit override wins. Otherwise it is computed from the
 * current FY's profile, or the most recent profile saved before it, under the current FY's rules — or, while
 * those haven't been added yet (each 1 April until they are), the latest year's that has rules. Only with no
 * saved profile at all is it the 31.2% default; a profile that can't be computed also gives 31.2%, but as
 * `fallback`, so nobody is told there is no profile. `current` is for tests.
 */
export async function resolveKpiTaxRate(
	appDb: AppDb,
	uid: string,
	current: string = currentFy(),
): Promise<KpiTaxRate> {
	const fallback: KpiTaxRate = {
		rate: DEFAULT_MARGINAL_RATE,
		source: "default",
		profileFy: null,
		rulesFy: null,
		currentFy: current,
	};
	const [override] = await appDb
		.select()
		.from(settings)
		.where(eq(settings.key, RATE_OVERRIDE_KEY));
	if (typeof override?.value === "number" && override.value > 0) {
		return { ...fallback, rate: override.value, source: "override" };
	}
	const rulesFy = rulesFyFor(current);
	if (!rulesFy) return fallback;
	let profileFy: string | null = null;
	try {
		const row = await latestProfile(appDb, current);
		if (!row) return fallback;
		profileFy = row.fy;
		const ledger = await ledgerIncome(row.fy, uid);
		const inputs = toInputs(row, ledger.rent);
		if (row.otherIncome == null) inputs.otherIncome = ledger.passive;
		const regime =
			(row.regimeChoice as Regime | null) ??
			compareRegimes(inputs, rulesFy).recommended;
		return {
			rate: marginalRate(inputs, regime, rulesFy),
			source: "profile",
			profileFy: row.fy,
			rulesFy,
			currentFy: current,
		};
	} catch (e) {
		console.error(
			"[tax] computing the after-tax KPI rate failed; using 31.2%:",
			e,
		);
		return { ...fallback, source: "fallback", profileFy };
	}
}

/** Whether the after-tax KPI switch is on (default true). */
export async function loadAfterTaxEnabled(appDb: AppDb): Promise<boolean> {
	const [row] = await appDb
		.select()
		.from(settings)
		.where(eq(settings.key, AFTER_TAX_KEY));
	return typeof row?.value === "boolean" ? row.value : true;
}
