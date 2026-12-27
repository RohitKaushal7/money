# 0020 — Cards hold the owner's own words, and the app doesn't rank them

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

The Cards page was a set of cards imported once by a script, with 14 fixed spend categories and a reward rate per
category. Nothing could be added or edited, and "best card for" was wrong: real card terms are conditions (a cap, a
minimum, a voucher bought first, once a month), and ranking them by a rate ignores exactly what decides the answer.
It also said nothing about what the owner asks most: which card at the till, which cards cost money for nothing, when
bills are due, and what closing one changes.

## Decision

1. **The app remembers; it never works out a winner.** A card has lines in the owner's words: what for, what they get,
   the catch, and a star on their own pick. Search matches those words and nothing else.
2. **"Not noted" is its own answer.** It is never shown as "earns nothing", or the reverse, on the page or over MCP. A
   line about something narrower than the search ("amazon pay" for "amazon") is only a caution.
3. **A card is one row,** its lines a JSON list on it. The change log undoes whole rows, so an LLM's edit to notes or
   lines can be taken back without new machinery. `cards` and `banks` are undoable entities.
4. **A bank holds the limit its cards share,** counted once. A card with a limit of its own says so. An unknown limit is
   reported as unknown, not zero.
5. **A fee counts only through Plan.** A card can point at the recurring expense that is its fee, and then shows that
   figure. Its own figure is a note, so a fee can't be counted twice.
6. **"Paid with" on an expense stays one text field.** Text that is a card's name is stored as a link
   (`paid_card_id`); anything else stays text. A card added later is matched by name on read, because a card write must
   not change expense rows and break undo on them.
7. **Dates come from two days of the month** (bill and due) in Indian time, and the owner says whether a card is used,
   except that paying something in Plan counts as use.
8. **Only the last four digits** of a card number are accepted, and card numbers are blanked in the server's log.
9. **The old tables went in two steps.** Migration 0019 wrote everything they said into each card's notes; 0020, a release
   later, dropped them once the owner had looked the cards over.

## Alternatives considered

- **Extend the reward tables.** Less to move, but keeps the fixed categories and rates that made the answers wrong, and
  turns adding a card into a long form.
- **Mostly notes.** The smallest change, but a search for "insurance" would match "no rewards on insurance" the same as a
  card that rewards it.
- **Use from statements or an expense tracker.** Nothing imported today says which card paid.

## Consequences

- The page knows only what it is told. A card with no lines is "not noted" everywhere until someone fills it in.
- Two cards can be starred for the same thing. Both are shown.
- An install that still keeps cards in `control.db` (before 2026-08-18) has to start v1.11.0 once first; later versions
  refuse to start rather than lose them.
- Changes to expenses logged before `paid_card_id` existed can't be undone, as with earlier new columns, nor can changes
  to cards from before 0020 dropped theirs.
