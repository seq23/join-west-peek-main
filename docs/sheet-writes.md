# Writing into a partner's Google Sheet

The Productions dashboard writes into the partner's own tracker in two places, both in
`functions/_lib/pd/data.mjs`:

- `writeRow` (changes to one existing row: stage, next step, date, notes): `values:batchUpdate`.
- `addDealFromInquiry` (a site inquiry joins the tracker as one new row): `values:append`.

Both use `valueInputOption=USER_ENTERED`, so dates, numbers and the stage dropdown behave as if
typed by hand. The cost: Sheets reads a text that starts with `=` as a FORMULA. The deal's
organization, need and notes come from a stranger's inquiry form, so without care a visitor could
type `=IMPORTXML(...)` or `=HYPERLINK(...)` and have it run when a partner opens the sheet
(OWASP "CSV/formula injection").

## The rule

Every cell goes through `serializeCell` (`functions/_lib/pd/sheetCell.mjs`) before it is sent. A
text starting with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading apostrophe;
Sheets reads that as "this is text" and does not show it. Numbers and booleans pass through (they
cannot start a formula). It is the same logic as `functions/_shared/sheetCell.ts` in
west-peek-network-os.

A new Sheets write in this repo must use `serializeCell` on every cell, or `valueInputOption=RAW`
where no date or number parsing is needed. Never send a person's text as-is under `USER_ENTERED`.

Docs: https://developers.google.com/sheets/api/reference/rest/v4/ValueInputOption

## Proof

`scripts/test_dashboard.mjs` (the "Productions dashboard gate" step in CI): the Google stand-in
behaves like `USER_ENTERED` (a leading apostrophe makes text, a text still starting `=` counts as a
formula in `g.formulaCells`). The cases write a hostile note and a hostile form organization
through both paths and require zero formulas and the text reading back as typed, plus unit cases
for `serializeCell`.

Read-only Sheets calls (`scripts/backfill_lead_contacts.mjs`, the sync reads) write nothing and
need no escape.
