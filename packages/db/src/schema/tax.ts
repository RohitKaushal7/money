import {
	IGNORE_REASONS,
	TAX_CATEGORIES,
	TAX_LINE_SOURCES,
} from "@money/shared";
import { sql } from "drizzle-orm";
import {
	index,
	integer,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { timestamps } from "./_helpers";

/**
 * Per-FY tax inputs (Q11 / issue 005). Income is auto-suggested from the ledger but stored here once
 * confirmed; deductions are manual (old-regime only). Capital gains are a manual FY-end entry, split into
 * the four rate buckets. Slab/regime rules are curated reference data (@money/shared/tax-reference), not here.
 */
export const taxProfiles = sqliteTable("tax_profiles", {
	id: integer("id").primaryKey({ autoIncrement: true }),
	/** e.g. "FY2026-27" */
	fy: text("fy").notNull().unique(),
	/** old | new | null (undecided) */
	regimeChoice: text("regime_choice"),
	salaryIncome: real("salary_income"),
	otherIncome: real("other_income"),
	/** HRA inputs. `rentPaid` overrides the ledger-derived rent when set (null → fall back to ledger). */
	basicSalary: real("basic_salary"),
	hraReceived: real("hra_received"),
	rentPaid: real("rent_paid"),
	metro: integer("metro", { mode: "boolean" }),
	/** { equityStcg, equityLtcg, crypto, otherStcg, otherLtcg } */
	capitalGains: text("capital_gains", { mode: "json" }),
	/** { s80c, s80d, s80tta, s80dd } */
	deductions: text("deductions", { mode: "json" }),
	notes: text("notes"),
	...timestamps,
});

/**
 * Files from the tax department, as the few lines worth keeping (ADR-0021). The file itself never gets here. At most
 * one of each kind per person and year: a newer one replaces it.
 */
export const taxFiles = sqliteTable(
	"tax_files",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		/** `people.id`, null = the owner */
		personId: integer("person_id"),
		/** ais | itr */
		kind: text("kind", { enum: ["ais", "itr"] }).notNull(),
		fy: text("fy").notNull(),
		/** YYYY-MM-DD, the last payment an AIS knows of */
		reportedTo: text("reported_to"),
		/** YYYY-MM-DD, when the file was made */
		fileDate: text("file_date"),
		/** a return's final figures, or what an AIS had that isn't kept */
		summary: text("summary", { mode: "json" }).notNull(),
		...timestamps,
	},
	(t) => [
		// Two, because SQLite never sees two nulls as the same person.
		uniqueIndex("tax_files_person_idx")
			.on(t.personId, t.kind, t.fy)
			.where(sql`${t.personId} is not null`),
		uniqueIndex("tax_files_owner_idx")
			.on(t.kind, t.fy)
			.where(sql`${t.personId} is null`),
	],
);

export const taxLines = sqliteTable(
	"tax_lines",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		fileId: integer("file_id")
			.notNull()
			.references(() => taxFiles.id, { onDelete: "cascade" }),
		source: text("source", { enum: TAX_LINE_SOURCES }).notNull(),
		category: text("category", { enum: TAX_CATEGORIES }),
		label: text("label"),
		payer: text("payer").notNull(),
		/** the payer's TAN */
		payerId: text("payer_id"),
		amount: real("amount").notNull(),
		tds: real("tds").notNull(),
		/** YYYY-MM-DD */
		date: text("date"),
		/** the year a tax payment is for */
		forFy: text("for_fy"),
	},
	(t) => [index("tax_lines_file_idx").on(t.fileId)],
);

/** Who pays someone interest, and which holding the owner says that is. Outlives the files it was seen in. */
export const taxPayers = sqliteTable("tax_payers", {
	id: integer("id").primaryKey({ autoIncrement: true }),
	personId: integer("person_id"),
	payer: text("payer").notNull(),
	/** every normalised name and TAN it has used */
	names: text("names", { mode: "json" }).$type<string[]>().notNull(),
	tans: text("tans", { mode: "json" }).$type<string[]>().notNull(),
	holdingIds: text("holding_ids", { mode: "json" })
		.$type<number[]>()
		.default([])
		.notNull(),
	/** gone | not_mine | other; null = not ignored */
	ignored: text("ignored", { enum: IGNORE_REASONS }),
	/** the owner said it is none of the holdings */
	none: integer("none", { mode: "boolean" }).default(false).notNull(),
	...timestamps,
});
