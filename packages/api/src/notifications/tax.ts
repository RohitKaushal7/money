import type { AppDb, ControlDb } from "@money/db";
import {
	aisReach,
	fyLabel,
	fyLabelForDate,
	type InvestmentType,
	TAX_YEARS,
} from "@money/shared";
import { type ReminderTax, taxWindows } from "@money/shared/notifications";
import { listInvestments } from "../holdings";
import { loadOfficial } from "../tax-files-store";
import { fyStartYear, loadProfile, rulesFyFor } from "../tax-profile";
import { loadForecast } from "../tax-rates";

/** What the yearly tax reminders need, read only on the days one of them can be open. */

interface UserContext {
	appDb: AppDb;
	controlDb: ControlDb;
	uid: string;
}

/** What pays with tax deducted; a savings account's interest isn't. */
const CUTS_TDS: readonly InvestmentType[] = ["fd", "bond", "ncd"];

/** One part, or nothing: a figure that can't be read must not take any other reminder down with it. */
async function attempt<T>(what: string, read: () => Promise<T>) {
	try {
		return await read();
	} catch (e) {
		console.error(`[notifications] the ${what} reminder failed:`, e);
		return undefined;
	}
}

async function advance(context: UserContext, today: string) {
	const fy = fyLabelForDate(today);
	const { cover, files } = await loadOfficial(context, fy, null, today);
	return cover
		? {
				fy,
				left: Math.round(cover.left),
				aisTo: files.ais?.reportedTo ?? null,
				aisMade: files.ais?.fileDate ?? null,
			}
		: undefined;
}

async function gains(context: UserContext, today: string) {
	const fy = fyLabelForDate(today);
	const rules = TAX_YEARS[rulesFyFor(fy) ?? ""];
	const holds = (await listInvestments(context.appDb)).some(
		(h) =>
			!h.ownerId &&
			(h.type === "equity" || h.type === "mutual_fund") &&
			h.active !== false &&
			(h.status ?? "active") === "active",
	);
	return holds && rules ? { fy, exempt: rules.cg.equityLtcgExempt } : undefined;
}

async function form121(context: UserContext, today: string) {
	const { forecast } = await loadForecast(context, undefined, today);
	return forecast.people.flatMap((p) => {
		if (!p.id || !p.name || !p.room || p.taxable > p.room.noTds.limit)
			return [];
		const holdings = p.holdings
			.filter(
				(h) =>
					h.status === "live" &&
					CUTS_TDS.includes(h.type) &&
					!h.taxFree &&
					!h.clubbed,
			)
			.map((h) => h.name);
		return holdings.length > 0
			? [{ personId: p.id, name: p.name, holdings }]
			: [];
	});
}

/** About the year before: the one whose return is due. */
async function filing(context: UserContext, today: string) {
	const fy = fyLabel(fyStartYear(fyLabelForDate(today)) - 1);
	const [profile, { files, filing: left }] = await Promise.all([
		loadProfile(fy, context.appDb),
		loadOfficial(context, fy, null, today),
	]);
	if (files.itr || !(profile?.salaryIncome || files.ais)) return undefined;
	const aisReady = files.ais !== null && aisReach(fy, files.ais) === "whole";
	return {
		fy,
		left: aisReady && left ? left.left : null,
		aisReady,
		leavesOut: left?.leavesOut ?? [],
	};
}

export async function loadReminderTax(
	context: UserContext,
	today: string,
): Promise<ReminderTax> {
	const open = taxWindows(today);
	const [a, g, f, r] = await Promise.all([
		open.advance && attempt("advance tax", () => advance(context, today)),
		open.gains && attempt("tax-free gains", () => gains(context, today)),
		open.form121 && attempt("Form 121", () => form121(context, today)),
		open.filing && attempt("filing", () => filing(context, today)),
	]);
	return {
		advance: a || undefined,
		gains: g || undefined,
		form121: f || undefined,
		filing: r || undefined,
	};
}
