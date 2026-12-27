# 0019 — Holdings have a taxpayer: other people as labels, not users

- **Status:** Accepted
- **Date:** 2026-12-27
- **Amends:** D1 of [0010](0010-single-user-and-naming.md) (no owner dimension) and the after-tax rule behind
  [0011](0011-kpi-coverage-ratio.md) / [0015](0015-coverage-ladder-and-wealth.md).

## Context

Investment income is taxed at the owner's top slab rate while TDS takes 10%, so it leaves a bill every July, and
nothing in the app said which holdings cause it. The usual answer is to hold some investments in the name of a
family member with little income, which needs the app to know whose name a holding is in and to show that
person's own money next to it without mixing the two. The after-tax KPI also took the marginal rate off every
income holding, including ones whose interest is exempt.

## Decision

1. **`people` are labels, not users.** A person is a name, a relation, and optionally a PAN and birth year, in the
   owner's own `app.db`. No login, no storage of their own, any number of them. The app still has one user per
   data directory; nothing but `investments` gets an owner.
2. **Three independent settings on a holding:** `owner_id` (whose name it is in; null = the app's owner), `tax_free`
   (its income is exempt) and `counts_in_plan` (off = someone else's money). Defaults leave a holding as it was.
   Money the owner puts in a parent's name is therefore taxed as the parent's *and* still counted in the plan.
3. **One place decides which holdings a feature sees** (`packages/api/src/holdings.ts`): coverage, wealth and net
   worth use the counted ones; reconcile uses those in the owner's own name, as only they pay into the owner's
   bank; lists, exports and tax use all of them.
4. **Who is taxed follows the clubbing rule** (`taxedAs`): what the owner gives a spouse or son's wife, and
   anything of a minor child's, stays taxed as the owner's whoever's name it is in.
5. **The after-tax rate is per holding:** nothing when tax-free, the owner's marginal rate for the owner's, and for
   someone else's their total tax over their taxable income. If the forecast fails, the owner's rate stands in.
6. **History uses today's tax status.** Snapshots stay pre-tax inputs; on replay each holding takes `tax_free` and
   `owner_id` from the current one, so marking something tax-free doesn't draw a jump in the trend.
7. **The forecast is a full year at today's holdings** (`taxForecast`), not the tax due for the year so far. "What
   if" runs the same function with other owners and saves nothing.
8. **A PAN is stored in full and never leaves the server.** Every read and the change log show `XXXPK1234L`; a
   procedure taking one lists it in its MCP meta `redact`.

## Alternatives considered

- **Build the page from ITR and AIS files.** Official, but months late, and bank FDs only appear after year end.
  They come later, as a check on the forecast (done in [0021](0021-official-figures-check-the-plan.md); an AIS turned out
  to run about a quarter behind, not a year).
- **A login per person with a family view.** The cleanest separation, but a holding taxed as one person's and
  counted in another's plan would have to exist twice.
- **One "mine or theirs" switch.** Coverage would fall with every gift although the family is better off.

## Consequences

- A gift is legally the receiver's, so net worth can include money the owner no longer owns. That is what
  `counts_in_plan` is for, and it is the owner's call per holding.
- Income a person has outside their holdings (a pension, rent) isn't modelled, so their room is overstated then.
- Change-log entries from before the new columns can't be undone, because undo compares whole rows. The same
  happened with earlier column additions.
