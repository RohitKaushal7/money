import {
	type AppDb,
	type ControlDb,
	investments,
	networthLogs,
} from "@money/db";
import {
	isISODate,
	type NetworthLog,
	networthSeries,
	toInr,
} from "@money/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { analyticsReady, withReader } from "../analytics";
import { protectedProcedure } from "../index";
import { loadRates } from "./currency";

/**
 * The **Net-worth log** router (issue 003). A curated time series of dated total-net-worth points, each
 * annotated with the annualised growth since the previous point (compute in `@money/shared/networth`).
 * SQLite-backed durable app-state — the API writes it directly (unlike DuckDB, which is read-only here;
 * ADR-0003). `today` and `logToday` reach into DuckDB read-only for the cash leg.
 */

type LogRow = typeof networthLogs.$inferSelect;

function toLog(r: LogRow): NetworthLog {
	return {
		id: r.id,
		asOf: r.asOf,
		value: r.value,
		source: r.source === "computed" ? "computed" : "manual",
		note: r.note ?? undefined,
	};
}

/** Today as YYYY-MM-DD (server clock). */
function todayISO(): string {
	return new Date().toISOString().slice(0, 10);
}

const dateInput = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD")
	.refine(isISODate, "expected a real date as YYYY-MM-DD");

/**
 * Sum, per account, of the balance of its most recent statement row = the cash leg of net worth, and the date
 * of the newest row behind it: a balance is only as current as the last statement imported.
 */
async function cashOnHand(
	uid: string,
): Promise<{ cash: number; cashAsOf: string | null }> {
	if (!analyticsReady(uid)) return { cash: 0, cashAsOf: null };
	return withReader(uid, async (reader) => {
		const rows = await reader.query<{ cash: number; as_of: string | null }>(
			`SELECT COALESCE(SUM(latest_balance), 0) AS cash,
			        strftime(MAX(last_date), '%Y-%m-%d') AS as_of
			 FROM (
			   SELECT account_id, last(balance ORDER BY txn_date) AS latest_balance,
			          MAX(txn_date) AS last_date
			   FROM transactions GROUP BY account_id
			 )`,
		);
		return {
			cash: Number(rows[0]?.cash ?? 0),
			cashAsOf: rows[0]?.as_of ?? null,
		};
	});
}

/** Σ current_value (normalised to INR) across live investments — matured principal still counts as wealth. */
async function investmentValue(
	appDb: AppDb,
	controlDb: ControlDb,
): Promise<number> {
	const [rows, rates] = await Promise.all([
		appDb
			.select({ v: investments.currentValue, currency: investments.currency })
			.from(investments)
			.where(eq(investments.active, true)),
		loadRates(controlDb),
	]);
	return rows.reduce((sum, r) => sum + toInr(r.v ?? 0, r.currency, rates), 0);
}

/** Net worth right now. The one computation behind both showing it and logging it, so they can't disagree. */
async function netWorthToday(context: {
	uid: string;
	appDb: AppDb;
	controlDb: ControlDb;
}) {
	const [{ cash, cashAsOf }, invested] = await Promise.all([
		cashOnHand(context.uid),
		investmentValue(context.appDb, context.controlDb),
	]);
	return {
		asOf: todayISO(),
		value: Math.round((cash + invested) * 100) / 100,
		cash,
		cashAsOf,
		invested,
	};
}

async function upsertLog(
	appDb: AppDb,
	asOf: string,
	value: number,
	source: "manual" | "computed",
	note?: string,
): Promise<void> {
	await appDb
		.insert(networthLogs)
		.values({ asOf, value, source, note })
		.onConflictDoUpdate({
			target: networthLogs.asOf,
			set: { value, source, note: note ?? null },
		});
}

export const networthRouter = {
	/** The full chronological series with per-step annualised growth + the headline CAGR. */
	list: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"The owner's net-worth log: dated total-net-worth points in INR, oldest first. Takes no input. Each point has `id`, `asOf` (YYYY-MM-DD), `value` (INR), `source` (manual | computed), optional `note`, `growth` (annualised simple growth since the previous point as a fraction, 0.1 = 10%; null for the first) and `days` since the previous point. Also returns `first`, `latest`, `change` (absolute INR, first to latest) and `cagr` (compound annual growth rate as a fraction; null with fewer than 2 points).",
			},
		})
		.handler(async ({ context }) => {
			const rows = await context.appDb.select().from(networthLogs);
			return networthSeries(rows.map(toLog));
		}),

	/** What net worth is right now, without logging it: the figure `logToday` would save. */
	today: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"The owner's net worth right now, computed but not saved. Takes no input. Returns `{ asOf, value, cash, cashAsOf, invested }` in INR: `value` = `cash` (latest statement balance of each account, as of `cashAsOf`, the date of the newest imported statement row; null when none is imported) + `invested` (the sum of `currentValue` of all active holdings, matured ones included). This is exactly what logging today would save; compare it with the newest point of the net-worth log to see what has changed since.",
			},
		})
		.handler(({ context }) => netWorthToday(context)),

	/** Compute today's net worth (cash + Σ current_value) and log it (source = computed; upserts today). */
	logToday: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Compute today's net worth and save it to the net-worth log. Takes no input. Net worth = cash on hand (latest statement balance of each account) + the sum of `currentValue` of all active holdings, converted to INR. Writes a point dated today with source computed, replacing any existing point for today (including one the owner entered by hand). Returns `{ asOf, value, cash, cashAsOf, invested }` in INR.",
			},
		})
		.handler(async ({ context }) => {
			const today = await netWorthToday(context);
			await upsertLog(
				context.appDb,
				today.asOf,
				today.value,
				"computed",
				"auto: cash + Σ current_value",
			);
			return today;
		}),

	/** Add / correct a manual net-worth point (upserts on date). */
	add: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Add or correct a manually entered net-worth point. Input: `asOf` (date, YYYY-MM-DD), `value` (total net worth in INR, not negative), optional `note`. If a point already exists for that date it is overwritten, replacing its value and note and marking it manual. Returns `{ ok: true }`.",
			},
		})
		.input(
			z.object({
				asOf: dateInput,
				value: z.number().nonnegative(),
				note: z.string().optional(),
			}),
		)
		.handler(async ({ context, input }) => {
			await upsertLog(
				context.appDb,
				input.asOf,
				input.value,
				"manual",
				input.note,
			);
			return { ok: true };
		}),

	/** Delete a logged point by id. */
	remove: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Permanently delete one point from the net-worth log. Input: `id` (whole number, the point's id from the net-worth list, not its date). Not undoable. Returns `{ ok: true }` even if no point had that id.",
			},
		})
		.input(z.object({ id: z.coerce.number().int().positive() }))
		.handler(async ({ context, input }) => {
			await context.appDb
				.delete(networthLogs)
				.where(eq(networthLogs.id, input.id));
			return { ok: true };
		}),
};
