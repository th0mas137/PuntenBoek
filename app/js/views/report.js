/**
 * "Rapport": printable report per student (or the whole class, one page each).
 * Route: #/rapport/<subject>[/<studentId|all>]. Options and comments live only in memory (never stored).
 */
import { h, mount } from '../dom.js';
import { store, students, ancestors, periodName, score, classOf } from '../store.js';
import { band, fmt, fmtScore, avg, fmtDate, downloadCsv, slug } from '../util.js';
import { legend } from './entry.js';
import { go } from '../main.js';

// View options survive re-renders while on the page; comments are per student id, in memory only.
const opts = { period: 'all', examples: false, allGoals: false };
const comments = new Map();

export function render(main, { subjectId, arg }) {
  const kids = students();
  const cls = classOf(subjectId);
  if (!kids.length) {
    mount(main, h('div.card', h('div.empty', h('h2', 'Geen leerlingen'), h('p', 'Deze klas heeft nog geen leerlingen.'),
      h('a.btn', { href: '#/beheer/klassen' }, 'Leerlingen toevoegen'))));
    return;
  }
  const all = arg === 'all';
  let student = kids.find((s) => s.id === Number(arg));
  if (!all && !student) {
    student = kids[0];
    history.replaceState(null, '', `#/rapport/${subjectId}/${student.id}`);
  }
  const shown = all ? kids : [student];
  const rerender = () => render(main, { subjectId, arg: all ? 'all' : String(student.id) });

  mount(main,
    toolbar(subjectId, kids, all ? null : student, rerender, () => exportCsv(cls, shown)),
    shown.map((s, i) => [reportPage(s, cls), i < shown.length - 1 && h('div.page-break')]));
}

// ---- Toolbar ------------------------------------------------------------------------------------------
function toolbar(subjectId, kids, student, rerender, onCsv) {
  const idx = student ? kids.indexOf(student) : -1;
  const sel = h('select', { 'aria-label': 'Leerling', on: { change: (e) => go('rapport', subjectId, e.target.value) } },
    h('option', { value: 'all', selected: !student }, 'Hele klas'),
    kids.map((s) => h('option', { value: s.id, selected: s.id === student?.id }, s.name)));
  const step = (d) => go('rapport', subjectId, kids[(idx + d + kids.length) % kids.length].id);
  const period = h('select', { 'aria-label': 'Periode', on: { change: (e) => { opts.period = e.target.value; rerender(); } } },
    h('option', { value: 'all', selected: opts.period === 'all' }, 'Alle periodes'),
    store.periods.map((p) => h('option', { value: p.id, selected: String(p.id) === opts.period }, p.name)));
  const check = (key, label) => h('label', h('input', { type: 'checkbox', checked: opts[key],
    on: { change: (e) => { opts[key] = e.target.checked; rerender(); } } }), label);
  const comment = student && h('textarea', {
    class: 'comment-input', rows: 2, maxlength: 1000, placeholder: 'Opmerking (wordt afgedrukt, niet bewaard)',
    'aria-label': 'Opmerking voor het rapport', value: comments.get(student.id) ?? '',
    on: { input: (e) => {
      comments.set(student.id, e.target.value);
      const out = document.querySelector(`[data-comment="${student.id}"]`);
      if (out) { out.hidden = !e.target.value.trim(); out.querySelector('p').textContent = e.target.value; }
    } },
  });
  return h('div.card.toolbar.no-print', h('div.body',
    h('div.row',
      h('button.icon', { title: 'Vorige leerling', 'aria-label': 'Vorige leerling', disabled: !student, on: { click: () => step(-1) } }, '◀'),
      sel,
      h('button.icon', { title: 'Volgende leerling', 'aria-label': 'Volgende leerling', disabled: !student, on: { click: () => step(1) } }, '▶'),
      period, check('examples', 'Toon voorbeelden'), check('allGoals', 'Ook doelen zonder score'),
      h('span.grow'),
      h('button', { on: { click: onCsv } }, 'CSV'),
      h('button.primary', { on: { click: () => window.print() } }, 'Afdrukken / PDF')),
    comment && h('div.row', comment)));
}

// ---- Data selection --------------------------------------------------------------------------------
const inPeriod = (t) => opts.period === 'all' || String(t.period_id) === opts.period;

/** EVA's (in the period filter) with any score for this student, and the goals to show. */
function selection(s) {
  const tests = store.tests.filter(inPeriod);
  const scorable = store.goals.filter((g) => g.scorable);
  const scored = (t, g) => score(t.id, g.id, s.id) != null;
  const cols = tests.filter((t) => scorable.some((g) => scored(t, g)));
  const goals = opts.allGoals ? scorable : scorable.filter((g) => cols.some((t) => scored(t, g)));
  return { cols, goals };
}

// ---- Report page -------------------------------------------------------------------------------------
function reportPage(s, cls) {
  const { cols, goals } = selection(s);
  const all = goals.flatMap((g) => cols.map((t) => score(t.id, g.id, s.id)));
  const total = avg(all);
  const perPeriod = store.periods
    .map((p) => ({ p, v: avg(cols.filter((t) => t.period_id === p.id).flatMap((t) => goals.map((g) => score(t.id, g.id, s.id)))) }))
    .filter((x) => x.v != null);
  const periodLabel = opts.period === 'all' ? 'Alle periodes' : periodName(Number(opts.period));
  const comment = comments.get(s.id) ?? '';

  return h('section.card.report', { 'aria-label': `Rapport ${s.name}` },
    h('header',
      h('div.grow',
        h('h1', `Rapport – ${store.subject.name}`),
        h('div.row.small.muted', h('strong', s.name), h('span', cls?.name ?? ''), h('span.badge.acc', periodLabel))),
      h('span.small.muted', `Afgedrukt op ${new Date().toLocaleDateString('nl-BE')}`)),
    h('div.body',
      cols.length
        ? h('div.row',
            h('span', 'Gemiddelde: '), h('strong.badge', { class: band(total) }, fmt(total)),
            perPeriod.map(({ p, v }) => h('span.small', `${p.name}: `, h('span.badge', { class: band(v) }, fmt(v)))))
        : h('p.muted', 'Geen scores voor deze selectie.')),
    (cols.length || opts.allGoals) && goals.length ? table(s, goals, cols) : null,
    h('div.body', legend()),
    h('div.body', { dataset: { comment: s.id }, hidden: !comment.trim() }, h('h3', 'Opmerking'), h('p.comment', comment)));
}

function table(s, goals, cols) {
  const body = h('tbody');
  let prev = [];
  for (const g of goals) {
    const path = ancestors(g);
    path.forEach((a, d) => {
      if (prev[d]?.id === a.id) return;
      body.append(h('tr.head', { class: `d${Math.min(d, 2)}` },
        h('td.g', { colspan: cols.length + 2, class: `ind${Math.min(d, 3)}` }, a.code && h('span.code', a.code), a.text)));
    });
    prev = path;
    const vals = cols.map((t) => score(t.id, g.id, s.id));
    const ra = avg(vals);
    const depth = Math.min(path.length, 3);
    body.append(h('tr',
      h('td.g', { class: depth ? `ind${depth}` : '' }, g.code && h('span.code', g.code), g.text,
        opts.examples && g.example && h('div.small.muted', 'Bv. ' + g.example)),
      vals.map((v) => h('td', { class: band(v) }, fmtScore(v))),
      h('td.avg', { class: band(ra) }, fmt(ra))));
  }
  const foot = cols.map((t) => avg(goals.map((g) => score(t.id, g.id, s.id))));
  const total = avg(goals.flatMap((g) => cols.map((t) => score(t.id, g.id, s.id))));
  return h('div.table-wrap.report-table',
    h('table.grid', { class: cols.length > 8 ? 'compact' : '' },
      h('thead', h('tr', h('th.g', { scope: 'col' }, 'Doel'),
        cols.map((t) => h('th', { scope: 'col', title: t.title },
          h('div.small', t.title), h('div.small.muted', [periodName(t.period_id), t.test_date && fmtDate(t.test_date)].filter(Boolean).join(' · ')))),
        h('th.avg', { scope: 'col' }, 'Gem.'))),
      body,
      h('tfoot', h('tr', h('td.g', 'Gemiddelde EVA'),
        foot.map((v) => h('td.avg', { class: band(v) }, fmt(v))),
        h('td.avg', { class: band(total) }, fmt(total))))));
}

// ---- CSV ------------------------------------------------------------------------------------------------
function exportCsv(cls, shown) {
  const rows = [['Leerling', 'Periode', 'EVA', 'Datum', 'Code', 'Doel', 'Score']];
  for (const s of shown) {
    const { cols, goals } = selection(s);
    for (const g of goals) for (const t of cols) {
      const v = score(t.id, g.id, s.id);
      if (v != null) rows.push([s.name, periodName(t.period_id), t.title, fmtDate(t.test_date), g.code, g.text, fmtScore(v)]);
    }
  }
  const who = shown.length === 1 ? slug(shown[0].name) : 'klas';
  downloadCsv(`rapport-${slug(cls?.name ?? '')}-${slug(store.subject.name)}-${who}.csv`, rows);
}

