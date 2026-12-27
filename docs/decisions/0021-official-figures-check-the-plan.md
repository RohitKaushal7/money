# 0021 — Official figures check the plan and never change it

- **Status:** Accepted
- **Date:** 2026-12-27
- **Builds on:** [0019](0019-holdings-have-a-taxpayer.md)

## Context

The tax forecast is worked out from holdings typed into the app, so nothing says when the list is wrong, and it doesn't
know what TDS has already been cut. The income tax portal publishes both: the AIS, what payers reported about a person,
about a quarter behind; and the return that was filed. The files are full of addresses, phone numbers and account
numbers, and an AIS is locked with a password made of the PAN and date of birth.

## Decision

1. **The browser opens the file.** It unlocks and reads it with Web Crypto and sends only the lines to keep, which the
   server checks again. The file and its password never leave the device, so no log has to be trusted with them, and
   importing isn't offered over MCP.
2. **Kept:** year, payer and TAN, kind of income, amount, TDS, date, tax paid, and a return's final figures. One file of
   each kind per person and year; a newer one replaces it.
3. **The PAN decides whose file it is.** An unknown one is asked about once and stored, in full but only ever shown
   masked. "Someone else's" forgets the files and the PAN.
4. **Only active entries count, and income in both lists of an AIS counts once,** the larger of the two. Kinds come from
   the category code, as section numbers changed with the 2025 Act.
5. **Payers are matched to holdings by the owner.** The app suggests by name and never links by itself. What the owner says
   belongs to the payer, not the file, and holds when its name or TAN changes; "none of them" is an answer too. Two payers are the same only when one whole
   name begins the other: a wrong merge would hide income.
6. **Not reported yet is not missing.** A file speaks only for what it had when it was made: up to its last payment, or for
   the whole year, banks included, when it was downloaded from the July after.
7. **Amounts are a rough guide.** Most holdings have no purchase date, and bonds that repay principal earned more earlier,
   so only double or half is worth a check.
8. **"Still to cover" has the same income on both sides:** a year of what is held, plus what payers who are held no longer
   already paid, against the tax taken on all of it. It leaves the salary to the employer and share gains out.
9. **A return is compared with the AIS of its year,** TDS by payer and income by kind. Differences are stated, never judged.

## Alternatives considered

- **Totals only.** Says something is off without saying what.
- **Leave the comparison to an LLM.** Least to build, but the page shows nothing and answers vary.
- **Upload the file and open it on the server.** Simpler, but then a password that is someone's PAN and date of birth, and
  everything in the file, passes through it.

## Consequences

- Opening an AIS needs HTTPS or localhost, as Web Crypto does.
- Only ITR-2 can be read; other forms are refused by name until one has been seen.
- Share and fund sales in the AIS are left out: their costs are the depository's estimates and differ from what is filed.
- Holdings are only compared for this year and the one just ended, as the app keeps today's holdings and not last year's.
- The Tax page uses one figure for this year's income besides the salary: worked out from the holdings and the AIS. One typed into
  Old vs new replaces it there only. The after-tax KPI keeps reading the profile as before.
- Tax the owner notes as paid counts at once, and stops counting when an imported AIS shows a payment of the same amount.
- Once a year has ended, and until its return is imported, the page and the July reminder say about what filing will leave to
  pay. That goes by the AIS alone, not the holdings, and there is no figure when the AIS stops early or has no salary in it: the
  tax deducted from a salary would be missing with it.
- The tax reminders (March, April, July) follow dates fixed by law, so they can be switched off but not moved.
