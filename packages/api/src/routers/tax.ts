import { type AppDb, settings, taxProfiles } from "@money/db";
import {
	breakevenDeduction,
	type CapitalGains,
	compareRegimes,
	type Deductions,
	fyBounds,
	fyLabelFor,
	hraExemption,
	ltcgHeadroom,
	marginalRate,
	netCapitalGains,
	TAX_YEARS,
	type TaxInputs,
} from "@money/shared";
import { ORPCError } from "@orpc/server";
import { desc, eq, lte } from "drizzle-orm";
import { z } from "zod";
import { analyticsReady, withReader } from "../analytics";
import { protectedProcedure } from "../index";

/**
 * The **tax** router (Q11 / issue 005). Per-FY old-vs-new comparison over a manually-confirmed profile, with
 * income auto-suggested from the ledger (DuckDB, read-only). Also owns the after-tax KPI knobs
 * (`after_tax_kpi` on/off + `marginal_rate_override`) which the plan router reads.
 */

const AFTER_TAX_KEY = "after_tax_kpi";
const RATE_OVERRIDE_KEY = "marginal_rate_override";
const DEFAULT_MARGINAL_RATE = 0.312;

const ZERO_CG: CapitalGains = {
	equityStcg: 0,
	equityLtcg: 0,
	crypto: 0,
	otherStcg: 0,
	otherLtcg: 0,
};
const ZERO_DED: Deductions = { s80c: 0, s80d: 0, s80tta: 0, s80dd: 0, hra: 0 };

const FY_LABEL = /^FY(\d{4})-\d{2}$/;

/** A financial-year label as every tax procedure takes it. */
const fyInput = z
	.string()
	.regex(FY_LABEL, 'must be a financial-year label like "FY2025-26"');

/** Start calendar year of a "FY2025-26" label. */
function fyStartYear(fy: string): number {
	const m = FY_LABEL.exec(fy);
	if (!m) {
		throw new ORPCError("BAD_REQUEST", {
			message: `Bad financial-year label "${fy}"; use one like "FY2025-26"`,
		});
	}
	return Number(m[1]);
}

/** The FY label for today (server clock). */
function currentFy(): string {
	const now = new Date();
	return fyLabelFor(now.getFullYear(), now.getMonth() + 1);
}

type ProfileRow = typeof taxProfiles.$inferSelect;

/** Assemble compute inputs from a stored profile + ledger rent (for HRA). */
function toInputs(row: ProfileRow | undefined, ledgerRent: number): TaxInputs {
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
async function ledgerIncome(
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

async function loadProfile(
	fy: string,
	appDb: AppDb,
): Promise<ProfileRow | undefined> {
	const [row] = await appDb
		.select()
		.from(taxProfiles)
		.where(eq(taxProfiles.fy, fy));
	return row;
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
	const rulesFy =
		current in TAX_YEARS ? current : Object.keys(TAX_YEARS).sort().at(-1);
	if (!rulesFy) return fallback;
	let profileFy: string | null = null;
	try {
		const [row] = await appDb
			.select()
			.from(taxProfiles)
			.where(lte(taxProfiles.fy, current))
			.orderBy(desc(taxProfiles.fy))
			.limit(1);
		if (!row) return fallback;
		profileFy = row.fy;
		const ledger = await ledgerIncome(row.fy, uid);
		const inputs = toInputs(row, ledger.rent);
		if (row.otherIncome == null) inputs.otherIncome = ledger.passive;
		const regime =
			(row.regimeChoice as "old" | "new" | null) ??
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

/** Just the rate from {@link resolveKpiTaxRate}, for the coverage figures. */
export async function loadKpiTaxRate(
	appDb: AppDb,
	uid: string,
): Promise<number> {
	return (await resolveKpiTaxRate(appDb, uid)).rate;
}

/** Whether the after-tax KPI switch is on (default true). */
export async function loadAfterTaxEnabled(appDb: AppDb): Promise<boolean> {
	const [row] = await appDb
		.select()
		.from(settings)
		.where(eq(settings.key, AFTER_TAX_KEY));
	return typeof row?.value === "boolean" ? row.value : true;
}

const cgInput = z.object({
	equityStcg: z.number().default(0),
	equityLtcg: z.number().default(0),
	crypto: z.number().default(0),
	otherStcg: z.number().default(0),
	otherLtcg: z.number().default(0),
});
const dedInput = z.object({
	s80c: z.number().default(0),
	s80d: z.number().default(0),
	s80tta: z.number().default(0),
	s80dd: z.number().default(0),
});

/** Drop undefined keys so a partial upsert never nulls an untouched column. */
function defined<T extends Record<string, unknown>>(obj: T): Partial<T> {
	const out: Partial<T> = {};
	for (const [k, v] of Object.entries(obj)) {
		if (v !== undefined) out[k as keyof T] = v as T[keyof T];
	}
	return out;
}

export const taxRouter = {
	/** Ledger-derived income suggestions for a FY (passive auto-summed; salary is a hint only). */
	suggestIncome: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					'Income figures for a financial year worked out from the owner\'s imported statements, to help fill in the tax profile. Input: `fy` (label like "FY2025-26"; the Indian financial year runs Apr 1 to Mar 31). Returns `{ fy, passive, salaryHint, rent, isCurrent }`: `passive` is the sum of taxable passive-income credits (e.g. interest) in INR, `salaryHint` the salary credits (a hint only, not authoritative), `rent` the rent paid, and `isCurrent` whether `fy` is the current year. All zero when no statements are imported. Read-only.',
			},
		})
		.input(z.object({ fy: fyInput }))
		.handler(async ({ context, input }) => {
			const { passive, salary, rent } = await ledgerIncome(
				input.fy,
				context.uid,
			);
			return {
				fy: input.fy,
				passive,
				salaryHint: salary,
				rent,
				isCurrent: input.fy === currentFy(),
			};
		}),

	/** The stored profile for a FY (or null). */
	get: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					'The owner\'s saved tax profile for one financial year, or null if none is saved. Input: `fy` (label like "FY2025-26"). Fields are INR amounts for that year: `salaryIncome`, `otherIncome`, `basicSalary`, `hraReceived`, `rentPaid`, `metro` (lives in a metro city, for HRA), `capitalGains` (equityStcg, equityLtcg, crypto, otherStcg, otherLtcg), `deductions` (s80c, s80d, s80tta, s80dd), `regimeChoice` (old | new | null when not yet chosen) and `notes`.',
			},
		})
		.input(z.object({ fy: fyInput }))
		.handler(
			async ({ context, input }) =>
				(await loadProfile(input.fy, context.appDb)) ?? null,
		),

	/** Upsert the confirmed profile. */
	upsert: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					'Create or update the owner\'s tax profile for one financial year. Input: `fy` (required, label like "FY2025-26"); every other field is optional and an omitted field keeps its stored value: `regimeChoice` (old | new), `salaryIncome`, `otherIncome`, `basicSalary`, `hraReceived`, `rentPaid` (all annual INR; `otherIncome` unset falls back to the taxable passive income seen in statements, `rentPaid` unset to the rent seen in statements), `metro` (true for a metro city), `capitalGains` (object of INR amounts, negative for a loss: equityStcg, equityLtcg, crypto, otherStcg, otherLtcg), `deductions` (object of INR amounts: s80c, s80d, s80tta, s80dd), `notes`. null clears a scalar field (regimeChoice, salaryIncome, otherIncome, basicSalary, hraReceived, rentPaid, metro, notes). `capitalGains` and `deductions` cannot be null and are not merged key by key: sending either replaces the whole stored object, with its unspecified keys set to 0. Returns the saved profile.',
			},
		})
		.input(
			z.object({
				fy: fyInput,
				regimeChoice: z.enum(["old", "new"]).nullish(),
				salaryIncome: z.number().nullish(),
				otherIncome: z.number().nullish(),
				basicSalary: z.number().nullish(),
				hraReceived: z.number().nullish(),
				rentPaid: z.number().nullish(),
				metro: z.boolean().nullish(),
				capitalGains: cgInput.optional(),
				deductions: dedInput.optional(),
				notes: z.string().nullish(),
			}),
		)
		.handler(async ({ context, input }) => {
			const values = defined(input);
			await context.appDb
				.insert(taxProfiles)
				.values({ ...values, fy: input.fy })
				.onConflictDoUpdate({ target: taxProfiles.fy, set: values });
			return (await loadProfile(input.fy, context.appDb)) ?? null;
		}),

	/** Old-vs-new comparison + breakeven + LTCG headroom for a FY. */
	compute: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					'Compare income tax under the old and new regimes for one financial year, from the saved profile plus passive income seen in statements. Input: `fy` (label like "FY2025-26"). Returns `old` and `new` (each regime\'s result, including `totalTax` and `unusedLoss`, capital losses that found no gain to set off against), the `recommended` regime, `saving` (INR difference between the two), the `breakeven` deduction at which old would match new, `ltcgHeadroom` (equity long-term gains still within the exempt limit), `hraExemption` (INR) and `availableFys` (the years the app has tax rules for). Read-only; amounts are annual INR.',
			},
		})
		.input(z.object({ fy: fyInput }))
		.handler(async ({ context, input }) => {
			if (!(input.fy in TAX_YEARS)) {
				throw new ORPCError("BAD_REQUEST", {
					message: `The app has no tax rules for ${input.fy}; it has them for ${Object.keys(TAX_YEARS).join(", ")}`,
				});
			}
			const [row, ledger] = await Promise.all([
				loadProfile(input.fy, context.appDb),
				ledgerIncome(input.fy, context.uid),
			]);
			const inputs = toInputs(row, ledger.rent);
			// fall back to the ledger's taxable passive sum when the profile hasn't stored otherIncome yet
			if (row?.otherIncome == null) inputs.otherIncome = ledger.passive;
			const cmp = compareRegimes(inputs, input.fy);
			return {
				fy: input.fy,
				...cmp,
				breakeven: breakevenDeduction(inputs, input.fy),
				ltcgHeadroom: ltcgHeadroom(
					netCapitalGains(inputs.capitalGains).net.equityLtcg,
					input.fy,
				),
				hraExemption: inputs.deductions.hra,
				availableFys: Object.keys(TAX_YEARS),
			};
		}),

	/** Pin the regime so a closed FY stays locked. */
	finalize: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					'Lock in the tax regime for a financial year so it stops following the recommendation. Input: `fy` (label like "FY2025-26") and `regimeChoice` (old | new). Only updates an existing profile; if none is saved for that year nothing changes and null is returned (save a profile first). Returns the profile.',
			},
		})
		.input(z.object({ fy: fyInput, regimeChoice: z.enum(["old", "new"]) }))
		.handler(async ({ context, input }) => {
			await context.appDb
				.update(taxProfiles)
				.set({ regimeChoice: input.regimeChoice })
				.where(eq(taxProfiles.fy, input.fy));
			return (await loadProfile(input.fy, context.appDb)) ?? null;
		}),

	/** The after-tax KPI knobs (switch + effective rate). */
	getKpiConfig: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"The after-tax setting for the coverage KPI. Takes no input. Returns `enabled` (when true, income holdings' returns are reduced by tax before being compared to expenses), `rate` (the marginal tax rate used, a fraction: 0.312 = 31.2%), `source` (override: the manual rate; profile: computed from the current year's tax profile, or the most recent one saved before it; default: 31.2%, used when no profile is saved; fallback: 31.2% for now, because a saved profile couldn't be computed just then, e.g. while an import is running; reading again later gives the computed rate), `profileFy` (the profile's year for source profile, or for fallback the profile that couldn't be computed when known; else null), `rulesFy` (for source profile: the year whose tax rules computed it — the current year's, or while the app has no rules for it yet, the latest year's that it has; else null) and `currentFy`.",
			},
		})
		.handler(async ({ context }) => ({
			enabled: await loadAfterTaxEnabled(context.appDb),
			...(await resolveKpiTaxRate(context.appDb, context.uid)),
		})),

	/** Toggle the switch and/or set a manual rate override (null clears it). */
	setKpiConfig: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Change the after-tax setting for the coverage KPI. Input, both optional: `enabled` (true to net income holdings' returns of tax in the KPI, false for pre-tax) and `rateOverride` (marginal tax rate as a fraction, positive: 0.312 = 31.2%; null removes the override so the rate comes from the tax profile again; omit to leave unchanged). This changes the headline coverage numbers. Returns the same fields as the after-tax setting read: `enabled`, `rate`, `source`, `profileFy`, `rulesFy`, `currentFy`.",
			},
		})
		.input(
			z.object({
				enabled: z.boolean().optional(),
				rateOverride: z.number().positive().nullish(),
			}),
		)
		.handler(async ({ context, input }) => {
			// One batch (one SQLite transaction), so the switch and the rate change together or not at all.
			const writes = [];
			if (input.enabled != null) {
				writes.push(
					context.appDb
						.insert(settings)
						.values({ key: AFTER_TAX_KEY, value: input.enabled })
						.onConflictDoUpdate({
							target: settings.key,
							set: { value: input.enabled },
						}),
				);
			}
			if (input.rateOverride === null) {
				writes.push(
					context.appDb
						.delete(settings)
						.where(eq(settings.key, RATE_OVERRIDE_KEY)),
				);
			} else if (input.rateOverride !== undefined) {
				writes.push(
					context.appDb
						.insert(settings)
						.values({ key: RATE_OVERRIDE_KEY, value: input.rateOverride })
						.onConflictDoUpdate({
							target: settings.key,
							set: { value: input.rateOverride },
						}),
				);
			}
			const [first, ...rest] = writes;
			if (first) await context.appDb.batch([first, ...rest]);
			return {
				enabled: await loadAfterTaxEnabled(context.appDb),
				...(await resolveKpiTaxRate(context.appDb, context.uid)),
			};
		}),
};
