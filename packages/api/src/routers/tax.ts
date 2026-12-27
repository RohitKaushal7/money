import { type AppDb, type ControlDb, settings, taxProfiles } from "@money/db";
import {
	breakevenDeduction,
	compareRegimes,
	fyLabelForDate,
	ltcgHeadroom,
	netCapitalGains,
	TAX_YEARS,
} from "@money/shared";
import { istToday } from "@money/shared/notifications";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { protectedProcedure } from "../index";
import { loadOfficial } from "../tax-files-store";
import {
	AFTER_TAX_KEY,
	currentFy,
	FY_LABEL,
	ledgerIncome,
	loadAfterTaxEnabled,
	loadProfile,
	RATE_OVERRIDE_KEY,
	resolveKpiTaxRate,
	toInputs,
} from "../tax-profile";
import { loadForecast } from "../tax-rates";

export { resolveKpiTaxRate } from "../tax-profile";

/**
 * The **tax** router (Q11 / issue 005). Per-FY old-vs-new comparison over a manually-confirmed profile, with
 * income auto-suggested from the ledger (DuckDB, read-only). Also owns the after-tax KPI knobs
 * (`after_tax_kpi` on/off + `marginal_rate_override`) which the plan router reads.
 */

/** A financial-year label as every tax procedure takes it. */
const fyInput = z
	.string()
	.regex(FY_LABEL, 'must be a financial-year label like "FY2025-26"');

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

/** This year's income besides the salary, the same figure "still to pay" is worked out on. */
async function workedOutIncome(
	context: { appDb: AppDb; controlDb: ControlDb; uid: string },
	fy: string,
): Promise<number> {
	const { cover } = await loadOfficial(context, fy, null);
	if (cover) return cover.income;
	const { forecast } = await loadForecast(context);
	return forecast.people.find((p) => p.id === null)?.taxable ?? 0;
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
					'Create or update the owner\'s tax profile for one financial year. Input: `fy` (required, label like "FY2025-26"); every other field is optional and an omitted field keeps its stored value: `regimeChoice` (old | new), `salaryIncome`, `otherIncome`, `basicSalary`, `hraReceived`, `rentPaid` (all annual INR; `otherIncome` unset is worked out: from the holdings and the AIS for this year, from statements for a past one, `rentPaid` unset to the rent seen in statements), `metro` (true for a metro city), `capitalGains` (object of INR amounts, negative for a loss: equityStcg, equityLtcg, crypto, otherStcg, otherLtcg), `deductions` (object of INR amounts: s80c, s80d, s80tta, s80dd), `notes`. null clears a scalar field (regimeChoice, salaryIncome, otherIncome, basicSalary, hraReceived, rentPaid, metro, notes). `capitalGains` and `deductions` cannot be null and are not merged key by key: sending either replaces the whole stored object, with its unspecified keys set to 0. Returns the saved profile.',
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
					'Compare income tax under the old and new regimes for one financial year, from the saved profile. Income besides the salary is the typed `otherIncome` of the profile, or, when none is typed, worked out from the holdings and the AIS for this year and from the statements for a past one. Input: "fy" (label like "FY2025-26"). Returns `old` and `new` (each regime\'s result, including `totalTax` and `unusedLoss`, capital losses that found no gain to set off against), the `recommended` regime, `saving` (INR difference between the two), the `breakeven` deduction at which old would match new, `ltcgHeadroom` (equity long-term gains still within the exempt limit), `hraExemption` (INR), `otherIncome` (`value` used, where it is `from`: typed | holdings | statements, and the `workedOut` figure, null for a past year), `salarySaved` (false = no salary for that year, so the comparison means little) and `availableFys` (the years the app has tax rules for). Read-only; amounts are annual INR.',
			},
		})
		.input(z.object({ fy: fyInput }))
		.handler(async ({ context, input }) => {
			if (!(input.fy in TAX_YEARS)) {
				throw new ORPCError("BAD_REQUEST", {
					message: `The app has no tax rules for ${input.fy}; it has them for ${Object.keys(TAX_YEARS).join(", ")}`,
				});
			}
			const isNow = input.fy === fyLabelForDate(istToday());
			const [row, ledger, workedOut] = await Promise.all([
				loadProfile(input.fy, context.appDb),
				ledgerIncome(input.fy, context.uid),
				isNow ? workedOutIncome(context, input.fy) : null,
			]);
			const inputs = toInputs(row, ledger.rent);
			// This year's is worked out like the rest of the Tax page; a past year's comes from its statements.
			const typed = row?.otherIncome ?? null;
			const otherIncome = {
				value: typed ?? workedOut ?? ledger.passive,
				from:
					typed !== null
						? ("typed" as const)
						: workedOut !== null
							? ("holdings" as const)
							: ("statements" as const),
				workedOut,
			};
			inputs.otherIncome = otherIncome.value;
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
				otherIncome,
				salarySaved: (row?.salaryIncome ?? 0) > 0,
				availableFys: Object.keys(TAX_YEARS),
			};
		}),

	/** What each holding costs in tax over a full year, per person, and what moving some would save. */
	forecast: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"What the holdings cost in income tax, holding by holding and person by person, to plan whose name to hold what in. It is a full year at today's holdings, not the tax due for the year so far, and leaves out TDS already cut. Input, optional: `moves`, a list of `{ holdingId, ownerId }` (`ownerId` a person's id from people_list, or null for the owner) to try holdings in other names; nothing is saved, and `saving` then says how much less tax everyone would pay together a year (negative = more). Returns `people`, the owner first (id and name null). Each has `taxable` and `taxFree` yearly income, `tax` (for the owner: what the holdings add on top of the salary), `rate`, `holdings` in their name (each with `yearlyIncome` and `tax`, null when growth, matured or inactive), and `room` (null for the owner) with `noTds` (how much more they can earn while Form 121 still stops TDS), `noTax` (how much more before any tax is due) and `returnAbove` (above this income they must file a return). `clubbed` true means the holding is in their name but the law taxes it as the owner's: money the owner gave a spouse or son's wife, or a minor child's. Also returns `totalTax` (what the holdings add), `wholeTax` (everyone's entire tax, the owner's salary included; compare forecasts on this one), `fy`, `salary` (null when none is saved: the owner's tax then can't be judged), and `profileFy` / `rulesFy`, the years the salary and the tax rules come from. Amounts are INR.",
			},
		})
		.input(
			z.object({
				moves: z
					.array(
						z.object({
							holdingId: z.coerce.number().int().positive(),
							ownerId: z.coerce.number().int().positive().nullable(),
						}),
					)
					.max(500)
					.optional(),
			}),
		)
		.handler(async ({ context, input }) => {
			const { my, forecast: now } = await loadForecast(context);
			let forecast = now;
			let saving: number | null = null;
			if (input.moves?.length) {
				const holdings = new Set(
					now.people.flatMap((p) => p.holdings.map((h) => h.id)),
				);
				const known = new Set(now.people.map((p) => p.id));
				const moves = input.moves.map((m) => {
					const holdingId = String(m.holdingId);
					const ownerId = m.ownerId === null ? null : String(m.ownerId);
					if (!holdings.has(holdingId)) {
						throw new ORPCError("BAD_REQUEST", {
							message: `No holding has the id ${holdingId}.`,
						});
					}
					if (!known.has(ownerId)) {
						throw new ORPCError("BAD_REQUEST", {
							message: `No person has the id ${ownerId}.`,
						});
					}
					return { holdingId, ownerId };
				});
				({ forecast } = await loadForecast(context, moves));
				saving = now.wholeTax - forecast.wholeTax;
			}
			return {
				fy: my.currentFy,
				profileFy: my.profileFy,
				rulesFy: my.rulesFy,
				salary: my.salary,
				...forecast,
				saving,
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
