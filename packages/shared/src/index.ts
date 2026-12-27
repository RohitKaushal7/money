/**
 * `@money/shared` — framework-agnostic domain helpers and types (ADR-0007).
 *
 * - `freedom` — when the portfolio becomes big enough to never run out (spec 2026-07-22).
 * - `dates` — one date format: stored `YYYY-MM-DD`, shown and typed `DD-MM-YYYY`.
 * - `fy` — Indian financial-year calendar helpers.
 * - `kinds` — the split `Kind` + `CashflowType` axes (ADR-0012).
 * - `categories` — the seed category taxonomy.
 * - `types` — domain & API response types.
 * - `credit-card` — a card as its owner describes it, bank by bank (ADR-0020).
 * - `card-dates` — when a card's bill comes and is due.
 * - `card-facts` — a card's fee, use and limit, and which ones are worth a look.
 * - `card-search` — which cards are noted for what is being paid.
 * - `coverage-history` — calendar rules for replaying the KPI month by month.
 * - `plan` — the plan-driven coverage KPI compute (ADR-0011 revised / ADR-0014).
 * - `networth` — the net-worth log series + per-step annualised growth (issue 003).
 * - `reconcile` — expected-vs-actual matching for the statement bridge (ADR-0014 / issue 008).
 * - `runway` — drawdown projection: how long the portfolio lasts if income stops (ADR-0016).
 * - `schedule` — when a recurring expense next takes money, and what it has taken so far.
 * - `payments` — the payment history of a recurring expense, as the owner wrote it down.
 * - `people` — whose name a holding is in, for tax (ADR-0019).
 * - `spending` — category spend trends vs plan budget (issue 009).
 * - `spending-insights` — the window summarised: typical month, rolling level, partial-month, YoY.
 * - `tax-files` — the few lines worth keeping of an AIS or a filed return (ADR-0021).
 * - `tax-forecast` — what each holding costs in tax a year, person by person (ADR-0019).
 * - `tax-official` — what the tax department has, next to the holdings and a filed return (ADR-0021).
 * - `tax-payers` — who paid what, one payer at a time.
 * - `statements` — the generic CSV importer mapping contract (spec 2026-07-21).
 */

export * from "./axio";
export * from "./card-dates";
export * from "./card-facts";
export * from "./card-search";
export * from "./categories";
export * from "./category-colors";
export * from "./coverage-history";
export * from "./credit-card";
export * from "./csv";
export * from "./currency";
export * from "./dates";
export * from "./freedom";
export * from "./fy";
export * from "./item-colors";
export * from "./kinds";
export * from "./money-flow";
export * from "./networth";
export * from "./payments";
export * from "./people";
export * from "./plan";
export * from "./reconcile";
export * from "./runway";
export * from "./schedule";
export * from "./spending";
export * from "./spending-insights";
export * from "./statements";
export * from "./tax";
export * from "./tax-files";
export * from "./tax-forecast";
export * from "./tax-official";
export * from "./tax-payers";
export * from "./tax-reference";
export * from "./types";
