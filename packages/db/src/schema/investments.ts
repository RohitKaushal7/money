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
 * Investment master data (user-edited) — the **Plan** that drives the coverage KPI (ADR-0011 revised /
 * ADR-0014). `income_class = income` investments contribute expected interest; `growth` ones contribute
 * via imputed drawdown. Realised cashflows/XIRR are DERIVED separately in DuckDB from statement rows.
 */
export const investments = sqliteTable("investments", {
	id: integer("id").primaryKey({ autoIncrement: true }),
	name: text("name").notNull(),
	/** asset class: bond | p2p | fd | ncd | savings | equity | mutual_fund | gold | other */
	type: text("type").notNull(),
	/** income | growth */
	incomeClass: text("income_class").notNull().default("income"),
	/** compute | nav_api | manual */
	valuationSource: text("valuation_source").notNull().default("manual"),
	isPassiveIncomeSource: integer("is_passive_income_source", {
		mode: "boolean",
	})
		.default(false)
		.notNull(),
	/** provider/counterparty, used to reconcile against statement rows ("Wint Wealth", "SustVest") */
	platform: text("platform"),
	/** rollup bucket: holdings sharing a group nest under one header with a weighted-avg XIRR (e.g. "SustVest", "Wint", "FDs") */
	group: text("group"),
	/** ISIN — the security's canonical identifier (bonds/NCDs/equities). Join key for coupons, ratings, tax. */
	isin: text("isin"),
	/** invested amount / cost basis (INR rupees) */
	principal: real("principal"),
	/** expected annual interest rate as a fraction, e.g. 0.11 (income investments) */
	annualRate: real("annual_rate"),
	/** explicit expected monthly interest (INR) — overrides principal×rate/12 for amortising instruments */
	expectedMonthlyInterest: real("expected_monthly_interest"),
	/** none|daily|weekly|monthly|quarterly|half_yearly|yearly|maturity */
	interestCadence: text("interest_cadence"),
	/** cash = interest deposited to the account (counts in the "cash in hand" tier); accrue = compounds/paid at maturity */
	payout: text("payout").notNull().default("accrue"),
	principalCadence: text("principal_cadence"),
	/** YYYY-MM-DD */
	startDate: text("start_date"),
	/** YYYY-MM-DD */
	maturityDate: text("maturity_date"),
	/** reinvest | withdraw | auto_renew */
	actionOnMaturity: text("action_on_maturity"),
	/** latest known value, in `currency` — feeds the wealth rollup + net worth */
	currentValue: real("current_value"),
	/** ISO 4217 code the monetary fields (principal, currentValue, expectedMonthlyInterest) are stored in */
	currency: text("currency").notNull().default("INR"),
	/** active | matured | closed */
	status: text("status").notNull().default("active"),
	/** type-specific extras: {compounding} | {scheme_code,units} | {symbol,qty} | {lots} */
	terms: text("terms", { mode: "json" }),
	active: integer("active", { mode: "boolean" }).default(true).notNull(),
	/** whose name it is in: `people.id`, null = the owner. No foreign key, so an undone delete always restores. */
	ownerId: integer("owner_id"),
	/** its income is exempt from tax (PPF, a share of an LLP's profit) */
	taxFree: integer("tax_free", { mode: "boolean" }).default(false).notNull(),
	/** false = someone else's money: tracked for their tax, left out of the owner's net worth and coverage */
	countsInPlan: integer("counts_in_plan", { mode: "boolean" })
		.default(true)
		.notNull(),
	notes: text("notes"),
	/** picked identity colour, an `ItemColor` key from @money/shared; null = dealt from the name */
	color: text("color"),
	...timestamps,
});

/**
 * Recurring committed outflows — the coverage-KPI denominator (ADR-0011 revised). Monthly-normalised in
 * `@money/shared`'s `monthlyAmount`. One-off / irregular spend does NOT live here (that's the actuals view).
 */
export const recurringExpenses = sqliteTable("recurring_expenses", {
	id: integer("id").primaryKey({ autoIncrement: true }),
	name: text("name").notNull(),
	category: text("category"),
	/** amount per period (per `cadence`), in `currency` */
	amount: real("amount").notNull(),
	/** ISO 4217 code `amount` is stored in (e.g. USD for Claude Max, EUR for the Contabo VPS) */
	currency: text("currency").notNull().default("INR"),
	/** monthly | quarterly | half_yearly | yearly */
	cadence: text("cadence").notNull().default("monthly"),
	active: integer("active", { mode: "boolean" }).default(true).notNull(),
	/** YYYY-MM-DD */
	startDate: text("start_date"),
	/** YYYY-MM-DD */
	endDate: text("end_date"),
	/** manual | seeded */
	source: text("source").notNull().default("manual"),
	/** what it is paid with, free text as the owner writes it: "UPI AutoPay", "Auto-debit"… */
	paidWith: text("paid_with"),
	/** `cards.id` when that is one of the owner's cards, and then `paid_with` is null. No foreign key, as above. */
	paidCardId: integer("paid_card_id"),
	/** false = never send due/ending reminders for this expense */
	remind: integer("remind", { mode: "boolean" }).default(true).notNull(),
	notes: text("notes"),
	/** picked identity colour, an `ItemColor` key from @money/shared; null = dealt from the name */
	color: text("color"),
	...timestamps,
});

/**
 * The payments a recurring expense actually took, as the owner wrote them down — the history behind "how much
 * have I paid for this", which the schedule alone gets wrong as soon as the price ever changed. Not matched
 * to any statement. Merged over the schedule by `@money/shared`'s `paymentHistory`: a scheduled date with no
 * row here is an estimate at today's price.
 *
 * No foreign key to `recurring_expenses`, on purpose: deleting an expense is undoable (the change log puts
 * the row back with the same id), so its payments are left in place to come back with it. AUTOINCREMENT ids
 * are never reused, so they can't attach to some other expense meanwhile.
 */
export const recurringPayments = sqliteTable(
	"recurring_payments",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		expenseId: integer("expense_id").notNull(),
		/** YYYY-MM-DD, the scheduled date this payment stands for; null = an extra charge outside the schedule */
		dueDate: text("due_date"),
		/** YYYY-MM-DD, when it was paid */
		date: text("date").notNull(),
		/** in `currency` */
		amount: real("amount").notNull(),
		currency: text("currency").notNull().default("INR"),
		/** paid (the owner said so) | estimated (frozen by the app when the price changed) | skipped */
		status: text("status").notNull().default("paid"),
		note: text("note"),
		...timestamps,
	},
	(t) => [uniqueIndex("rp_expense_due_idx").on(t.expenseId, t.dueDate)],
);

/** Manually-entered current values; the resolved valuation series is rebuilt in DuckDB (spec §5). */
export const investmentValuationsManual = sqliteTable(
	"investment_valuations_manual",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		investmentId: integer("investment_id").notNull(),
		/** YYYY-MM-DD */
		asOf: text("as_of").notNull(),
		/** INR (rupees) */
		value: real("value").notNull(),
		note: text("note"),
		...timestamps,
	},
	(t) => [index("ivm_investment_idx").on(t.investmentId)],
);
