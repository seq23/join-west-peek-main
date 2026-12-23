/**
 * One value, as the cell written into a partner's Google Sheet.
 *
 * Rows are written with valueInputOption=USER_ENTERED (so dates, numbers and the stage dropdown
 * keep working), which means Sheets reads a leading "=" as a FORMULA. The Productions site forms
 * feed these rows (the deal's name, need and notes come from a stranger's inquiry), so a visitor
 * could type =IMPORTXML(...) or =HYPERLINK(...) and have it run when a partner opens the sheet
 * (OWASP "CSV/formula injection"). A text that would start a formula (= + - @, tab, carriage
 * return) gets a leading apostrophe: Sheets reads that as "this is text" and does not show it.
 *
 * Same logic as west-peek-network-os functions/_shared/sheetCell.ts. Numbers and booleans are
 * not text a person typed, so they pass through untouched (a number cannot start a formula).
 * See docs/sheet-writes.md.
 */
export const FORMULA_START = /^[=+\-@\t\r]/;

export function serializeCell(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  let text;
  if (Array.isArray(value)) text = value.join(', ');
  else if (typeof value === 'object') text = JSON.stringify(value);
  else text = String(value);
  return FORMULA_START.test(text) ? `'${text}` : text;
}
