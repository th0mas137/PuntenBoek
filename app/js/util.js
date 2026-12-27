/** Pure helpers shared by all views. */

/** Colour band for a 0–5 score (same thresholds as the original puntenboek). */
export const band = (v) => (v == null ? '' : v < 1.5 ? 'b1' : v < 2.5 ? 'b2' : v <= 3 ? 'b3' : v < 4.5 ? 'b4' : 'b5');

/** 4.25 → "4,3" (one decimal, Dutch comma); null → "". */
export const fmt = (v) => (v == null ? '' : (Math.round(v * 10) / 10).toString().replace('.', ','));

/** A single score as stored, max two decimals: 2.47 → "2,47", so the text always matches its colour. */
export const fmtScore = (v) => (v == null ? '' : (Math.round(v * 100) / 100).toString().replace('.', ','));

/** Average of the non-null values, or null. */
export function avg(values) {
  let sum = 0, n = 0;
  for (const v of values) if (v != null) { sum += v; n++; }
  return n ? sum / n : null;
}

/**
 * Parse user input "4,5" / "4.5" / " 3 " → number in [0,5]; "" → null; anything else → NaN.
 * Points on a total also work: "14/20" → 3.5.
 * Accepts the Dutch decimal comma (number inputs do not), max two decimals.
 */
export function parseScore(text) {
  const s = String(text).trim().replace(',', '.');
  if (s === '') return null;
  if (s.includes('/')) return parsePoints(s, null);
  if (!/^\d(\.\d{1,2})?$|^5(\.0{1,2})?$|^\.\d{1,2}$/.test(s)) return NaN;
  const v = Number(s);
  return v >= 0 && v <= 5 ? v : NaN;
}

/** Points on a total → score on 5, rounded to two decimals (as stored): 10 on 20 → 2.5. */
export const toScore = (points, max) => Math.round(points * 500 / max) / 100;

/** Parse points on `max` ("10", "10,5") or on an own total ("5/7") → score on 5; "" → null; invalid → NaN. */
export function parsePoints(text, max) {
  const s = String(text).trim().replace(/,/g, '.');
  if (s === '') return null;
  const m = /^(\d{1,3}(?:\.\d{1,2})?)(?:\s*\/\s*(\d{1,3}))?$/.exec(s);
  if (!m) return NaN;
  const points = Number(m[1]), total = m[2] === undefined ? max : Number(m[2]);
  return total >= 1 && points <= total ? toScore(points, total) : NaN;
}

/** Score on 5 → points on `max`: the roundest number of points that gives exactly this score (2.33 on 15 → 7). */
export function toPoints(score, max) {
  const exact = score * max / 5;
  for (const step of [1, 2, 10]) {
    const p = Math.round(exact * step) / step;
    if (toScore(p, max) === score) return p;
  }
  return exact;
}

/** "2026-12-01" → "1/12/2026"; null → "". */
export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d}/${m}/${y}`;
}

export const collator = new Intl.Collator('nl', { numeric: true, sensitivity: 'base' });

/**
 * Parse pasted spreadsheet text or a CSV file into rows of cells.
 * Detects the delimiter (tab from Excel, else ; or ,) and handles "quoted ""cells""".
 */
export function parseTable(text) {
  text = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const first = text.split('\n', 1)[0];
  const delim = first.includes('\t') ? '\t' : (first.split(';').length >= first.split(',').length ? ';' : ',');
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
}

/** Build CSV text (semicolon, Excel-friendly, formula-injection safe) and download it. */
export function downloadCsv(filename, rows) {
  const cell = (x) => {
    let s = String(x ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const text = '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const slug = (s) => String(s).normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').toLowerCase();
