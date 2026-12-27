import { CARD_USAGES, CARD_VERDICTS, type CardUse } from "@money/shared";
import { sql } from "drizzle-orm";
import {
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
});
