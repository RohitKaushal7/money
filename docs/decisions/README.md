# Architecture Decision Records

Each file records one decision: **Context / Decision / Rationale / Consequences**. ADRs are append-only —
supersede rather than silently edit. An *unimplemented* ADR may be revised in place with a dated provenance
note (see 0011, revised 2026-07-19 before the KPI shipped).

| # | Decision |
|---|----------|
| [0001](0001-two-data-stores.md) | Two data stores split by workload (DuckDB analytical, SQLite app-state) |
| [0002](0002-raw-exports-source-of-truth.md) | Raw statement exports are the immutable source of truth |
| [0003](0003-ingest-owns-readwrite.md) | Ingest owns the sole read-write DuckDB connection; the API is read-only |
| [0004](0004-overrides-in-sqlite-via-attach.md) | Manual overrides live in SQLite, joined into the rebuild via `ATTACH` |
| [0005](0005-orpc-internal-and-openapi.md) | oRPC surfaces both a typed internal client and an OpenAPI/REST API |
| [0006](0006-layered-auth.md) | Layered auth: tailnet + Better-Auth sessions + scoped keys |
| [0007](0007-shared-types-package.md) | Shared-types package (`@money/shared`) |
| [0008](0008-migrations.md) | Migrations: Drizzle for SQLite; rebuildable transforms for DuckDB |
| [0009](0009-duckdb-node-api-isolated.md) | `@duckdb/node-api` is the client, isolated in `@money/analytics` |
| [0010](0010-single-user-and-naming.md) | Single-user for now; scaffold naming reconciliation; deferrals (D4/D5) |
| [0011](0011-kpi-coverage-ratio.md) | KPI: passive-income coverage ratio (**plan-driven**; expected interest ÷ expected recurring) — *revised 2026-07-19* |
| [0012](0012-transaction-kinds-and-splits.md) | Ledger model: transaction kinds, splits, orthogonal investment-linkage |
| [0013](0013-idempotent-ingest-and-ui-import.md) | Idempotent ingest (deterministic txn_id); UI import via the ingest runner |
| [0014](0014-plan-vs-actuals.md) | Plan vs Actuals: two-scene architecture (SQLite plan drives the KPI; statement is actuals) |
| [0015](0015-coverage-ladder-and-wealth.md) | Coverage ladder (cash ⊆ fixed ⊆ total) + investment grouping, payout tiers, auto-expiry, wealth rollup — *revises 0011* |
| [0016](0016-runway-model.md) | Runway is modelled (return and inflation), not divided |
| [0017](0017-claude-mcp-access.md) | Claude access: MCP endpoint inside the API, personal access tokens, sandboxed read-only SQL, OAuth deferred |
| [0018](0018-recurring-payment-history.md) | Recurring payment history: an owner-kept ledger laid over the schedule; a new price applies from now on |
| [0019](0019-holdings-have-a-taxpayer.md) | Holdings have a taxpayer: other people as labels, not users; tax-free and counts-in-plan per holding; full-year tax forecast — *amends 0010 D1* |
| [0020](0020-cards-in-the-owners-words.md) | Cards hold the owner's own words and aren't ranked; banks hold shared limits; fees count only through Plan; "Paid with" links by name |
| [0021](0021-official-figures-check-the-plan.md) | AIS and ITR imports check the plan and never change it; opened in the browser; payers linked to holdings by the owner |

These ADRs are the durable design record — the *why* behind every hard rule in `CLAUDE.md`. See
`docs/roadmap.md` for phasing.

The working notes they came from (per-feature plans and design specs) are deliberately **not published**:
they are point-in-time snapshots that go stale as soon as the code moves on, and they quote real balances,
holdings and bank-statement narrations. When an ADR and a memory of some old plan disagree, the ADR wins.
