# 0018 — Recurring payment history: an owner-kept ledger laid over the schedule

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

A recurring expense's sheet showed "N payments since … ≈ ₹X", computed as *payments the schedule says
happened × today's price*. That figure is wrong as soon as the price ever moved: car insurance that cost
₹25k, then ₹15k, then ₹6.5k was reported as 3 × ₹6.5k; a subscription that went Pro → Max → Ultra was
reported at the Ultra price for its whole life. The owner wants the true total paid per expense, with every
past payment visible and editable.

## Decision

1. **A payment ledger per expense** — `recurring_payments` in SQLite (app state, ADR-0008): one row per
   payment with its date, amount, currency, note and a `status`: `paid` (the owner wrote it down),
   `estimated` (the app's guess, frozen at the price of the time) or `skipped`. A row's `due_date` is the
   scheduled date it stands for; a null `due_date` is an extra charge outside the schedule (a prorated
   upgrade, a one-off fee).
2. **Laid over the schedule, not replacing it** (`@money/shared` `paymentHistory`). Each scheduled date up to
   today shows its stored row, or an *estimate at today's price* when none is stored. The total is paid +
   estimated, and the UI marks an estimate with "≈" until it is written down. A stored row whose date left
   the schedule (a corrected start date, a changed cadence) claims the nearest free scheduled date within half
   a period, so fixing a date never doubles a payment; an unmatched *paid* row stays as an extra charge, an
   unmatched estimate or skip is dropped.
3. **A new price applies from now on.** When an expense's amount or currency changes, the estimates for
   payments due *after the day it was added* are stored at the old price first (one batch with the update).
   Payments up to that day were back-filled from the price typed in when it was added, so a price edit is as
   likely a correction as a change, and they follow the new price until written down.
4. **"Every payment after this one was this price too"** sets every later scheduled payment up to today
   (skips aside) to the edited payment's amount, as `paid` — one edit records a plan change.
5. **Not reconciled with statements.** "Paid" means the owner said so (ADR-0014 keeps plan and actuals
   apart). The coverage KPI still uses the expense's current price; the history is a record, not an input.
6. **No foreign key to `recurring_expenses`.** Deleting an expense is undoable (the change log re-inserts it
   with the same id, ADR-0017), so its payments stay and come back with it. AUTOINCREMENT ids are never
   reused. Payment writes are audit-logged but are not themselves undoable.

## Alternatives considered

- **Price periods** ("₹25k from Dec 2024, ₹15k from Dec 2025…") with payments derived from them: less to
  type, but cannot show a skipped month or a one-off charge, and is still an estimate.
- **Materialising every scheduled payment as a row** as time passes: needs a writer on read or a job, and
  every past row would carry a guessed price indistinguishable from a recorded one.

## Consequences

- The sheet's history shows real totals, varying bar heights and a per-payment editor; a new, unsaved expense
  keeps the old schedule-only estimate.
- MCP gains `plan_payments`, `plan_set_payment`, `plan_remove_payment` and `plan_confirm_payments`.
