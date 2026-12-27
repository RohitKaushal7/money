import { CARD_USAGES, CARD_VERDICTS, type CardUse } from "@money/shared";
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

/** Where cards come from, and the credit limit they share. Cards point here; nothing else does. */
export const banks = sqliteTable(
	"banks",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		name: text("name").notNull(),
		/** INR, shared by its cards; null = not known */
		creditLimit: real("credit_limit"),
		...timestamps,
	},
	(t) => [uniqueIndex("banks_name_idx").on(sql`lower(${t.name})`)],
);

/**
 * The owner's credit cards, in their own words (ADR-0020). One row holds everything about a card, its lines
 * included, so the change log can undo any edit to it. No foreign keys on the ids it points to, so an undone
 * delete always restores; a pointer to something gone reads as not set.
 */
export const cards = sqliteTable("cards", {
	id: integer("id").primaryKey({ autoIncrement: true }),
	name: text("name").notNull().unique(),
	bankId: integer("bank_id"),
	/** four digits; never more of the number than this */
	last4: text("last4"),
	why: text("why"),
	/** keep | unsure | close; null = not decided */
	verdict: text("verdict", { enum: CARD_VERDICTS }),
	/** regular | rare | unused, as the owner marks it; null = not marked */
	usage: text("usage", { enum: CARD_USAGES }),
	/** what it is good for and what it earns nothing on */
	uses: text("uses", { mode: "json" }).$type<CardUse[]>().default([]).notNull(),
	notes: text("notes"),
	/** INR; null = it shares its bank's */
	ownLimit: real("own_limit"),
	/** day of the month, 1–31 */
	billDay: integer("bill_day"),
	dueDay: integer("due_day"),
	/** YYYY, YYYY-MM or YYYY-MM-DD */
	opened: text("opened"),
	/** INR a year with GST; 0 = free for life, null = not known */
	annualFee: real("annual_fee"),
	feeWaiver: text("fee_waiver"),
	/** `recurring_expenses.id` of its fee in Plan */
	feeExpenseId: integer("fee_expense_id"),
	/** YYYY-MM-DD; null = open */
	closedOn: text("closed_on"),
	...timestamps,

	// Superseded 2026-12: 0019 carried these, and the tables below, into `notes`. Nothing reads them; they are
	// dropped in the release after, once the carried-over notes have been looked at.
	network: text("network"),
	issuer: text("issuer"),
	isLtf: integer("is_ltf", { mode: "boolean" }).default(false).notNull(),
	feeWaiverSpend: real("fee_waiver_spend"),
	forexMarkup: real("forex_markup"),
	vintageYear: integer("vintage_year"),
	active: integer("active", { mode: "boolean" }).default(true).notNull(),
	variant: text("variant"),
	status: text("status").default("active"),
	joiningFee: real("joining_fee"),
	feeWaiverCondition: text("fee_waiver_condition"),
	forexMarkupText: text("forex_markup_text"),
	lastUpdated: text("last_updated"),
	termsEffective: text("terms_effective"),
	confidence: text("confidence"),
	inWallet: integer("in_wallet", { mode: "boolean" }).default(false).notNull(),
	tier: text("tier"),
});

// ── superseded (see `cards`) ─────────────────────────────────────────────────────────────────────────

export const cardRewardRules = sqliteTable(
	"card_reward_rules",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		cardId: integer("card_id")
			.notNull()
			.references(() => cards.id, { onDelete: "cascade" }),
		category: text("category").notNull(),
		rate: real("rate"),
		cap: real("cap"),
		condition: text("condition"),
		/** cashback | points | voucher */
		rewardType: text("reward_type"),
		/** ₹ value per point, for points cards */
		pointValue: real("point_value"),
		isExclusion: integer("is_exclusion", { mode: "boolean" })
			.default(false)
			.notNull(),
		/** raw rate string, e.g. "0.2% (1x)" (numeric `rate` is parsed from this for ranking) */
		rateText: text("rate_text"),
		/** raw cap string when non-numeric, e.g. "25,000 RP/month combined" */
		capText: text("cap_text"),
		rewardCurrency: text("reward_currency"),
		/** base/default rate (true) vs an accelerated category boost (false) */
		isBase: integer("is_base", { mode: "boolean" }).default(false).notNull(),
		notes: text("notes"),
		...timestamps,
	},
	(t) => [index("crr_card_idx").on(t.cardId)],
);

export const cardExtras = sqliteTable("card_extras", {
	cardId: integer("card_id")
		.primaryKey()
		.references(() => cards.id, { onDelete: "cascade" }),
	milestones: text("milestones", { mode: "json" }),
	gotchas: text("gotchas", { mode: "json" }),
	lounge: text("lounge", { mode: "json" }),
	exclusions: text("exclusions", { mode: "json" }),
	bestFor: text("best_for", { mode: "json" }),
	avoidFor: text("avoid_for", { mode: "json" }),
	redemption: text("redemption", { mode: "json" }),
	sources: text("sources", { mode: "json" }),
	...timestamps,
});

/** Monthly spend by category, used to match cards to rewards (from packages/info spending-profile). */
export const cardSpendProfile = sqliteTable("card_spend_profile", {
	category: text("category").primaryKey(),
	monthlyAmount: real("monthly_amount").notNull(),
	...timestamps,
});

/** Which card is assigned to each purpose (from packages/info decision-history). */
export const cardAssignments = sqliteTable("card_assignments", {
	purpose: text("purpose").primaryKey(),
	cardId: integer("card_id")
		.notNull()
		.references(() => cards.id),
	note: text("note"),
	...timestamps,
});
