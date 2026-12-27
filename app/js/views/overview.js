/** "Overzicht": class results at a glance – per EVA (students × EVA's) or per doel (goals × students). */
import { h, mount } from '../dom.js';
import { store, students, ancestors, goalLabel, score, classOf } from '../store.js';
import { band, fmt, avg, fmtDate, downloadCsv, slug } from '../util.js';
import { legend } from './entry.js';

let mode = 'eva'; // 'eva' | 'doel'

export function render(main) {
  const kids = students();
  const sub = classOf(store.subjectId);
  const seg = h('div.subnav', { role: 'tablist' },
    [['eva', "Per EVA"], ['doel', 'Per doel']].map(([m, label]) => h('a', {
      href: '#', role: 'tab', 'aria-current': mode === m ? 'page' : null,
      on: { click: (e) => { e.preventDefault(); mode = m; render(main); } },
    }, label)));
  const table = mode === 'eva' ? byTest(kids) : byGoal(kids);
  mount(main, h('section.card',
    h('header', h('div.grow', h('h1', `Overzicht – ${sub?.name ?? ''} · ${store.subject.name}`),
      h('p.small.muted', mode === 'eva'
        ? 'Gemiddelde score per leerling per EVA (over de doelen van die EVA). Klik een naam voor details.'
        : 'Gemiddelde score per doel en leerling over alle EVA\'s: toont welke doelen extra aandacht vragen.')),
    h('button.ghost', { on: { click: () => exportCsv(table, sub) } }, 'CSV')),
    h('div.body.toolbar', seg, h('span.grow'), legend()),
    kids.length && store.tests.length ? h('div.table-wrap', table) : h('div.empty', 'Nog geen leerlingen of EVA\'s.')));
}

/** Students × EVA's (+ average per period and overall). */
function byTest(kids) {
  const periods = store.periods.map((p) => ({ p, tests: store.tests.filter((t) => t.period_id === p.id) })).filter((x) => x.tests.length);
  const goalsOf = (t) => [...(store.testGoals.get(t.id) ?? [])];
  const testAvg = (t, s) => avg(goalsOf(t).map((g) => score(t.id, g, s.id)));
  const periodAvg = (ts, s) => avg(ts.flatMap((t) => goalsOf(t).map((g) => score(t.id, g, s.id))));
  const cellv = (v) => h('td.avg', { class: band(v) }, fmt(v));
  return h('table.grid',
    h('thead',
      h('tr', h('th.g', { rowspan: 2 }, 'Leerling'), periods.map(({ p, tests }) => h('th', { colspan: tests.length + 1 }, p.name)), h('th.avg', { rowspan: 2 }, 'Totaal')),
      h('tr', periods.map(({ tests }) => [
        tests.map((t) => h('th.vert', { title: t.title + (t.test_date ? ' – ' + fmtDate(t.test_date) : '') },
          h('a', { href: `#/invoer/${store.subjectId}/${t.id}` }, t.title.length > 28 ? t.title.slice(0, 27) + '…' : t.title))),
        h('th.avg', 'Gem.'),
      ]))),
    h('tbody', kids.map((s) => h('tr',
      h('td.g', h('a', { href: `#/leerling/${store.subjectId}/${s.id}` }, s.name)),
      periods.map(({ tests }) => [tests.map((t) => cellv(testAvg(t, s))), cellv(periodAvg(tests, s))]),
      cellv(periodAvg(store.tests, s))))),
    h('tfoot', h('tr', h('td.g', 'Klasgemiddelde'),
      periods.map(({ tests }) => [tests.map((t) => cellv(avg(kids.map((s) => testAvg(t, s))))), cellv(avg(kids.map((s) => periodAvg(tests, s))))]),
      cellv(avg(kids.map((s) => periodAvg(store.tests, s)))))));
}

/** Goals × students: average over all EVA's per goal. */
function byGoal(kids) {
  const goalAvg = (g, s) => avg(store.tests.map((t) => score(t.id, g.id, s.id)));
  const goals = store.goals.filter((g) => g.scorable && kids.some((s) => goalAvg(g, s) != null));
  const body = h('tbody');
  let prev = [];
  for (const g of goals) {
    const path = ancestors(g);
    path.forEach((a, d) => {
      if (prev[d]?.id !== a.id) body.append(h('tr.head', { class: `d${Math.min(d, 2)}` }, h('td.g', { colspan: kids.length + 2, class: `ind${Math.min(d, 3)}` }, a.code && h('span.code', a.code), a.text)));
    });
    prev = path;
    const vals = kids.map((s) => goalAvg(g, s));
    body.append(h('tr', h('td.g', { class: path.length ? `ind${Math.min(path.length, 3)}` : '', title: goalLabel(g) }, g.code && h('span.code', g.code), g.text),
      vals.map((v) => h('td.avg', { class: band(v) }, fmt(v))), h('td.avg', { class: band(avg(vals)) }, fmt(avg(vals)))));
  }
  if (!goals.length) body.append(h('tr', h('td.empty', { colspan: kids.length + 2 }, 'Nog geen scores.')));
  return h('table.grid',
    h('thead', h('tr', h('th.g', 'Doel'), kids.map((s) => h('th', { class: kids.length > 12 ? 'vert' : '' }, h('a', { href: `#/leerling/${store.subjectId}/${s.id}` }, s.name))), h('th.avg', 'Gem.'))),
    body);
}

/** Export exactly what is shown (header rows + body), values with Dutch commas. */
function exportCsv(table, cls) {
  const rows = [...table.querySelectorAll('tr')].map((tr) => [...tr.cells].flatMap((c) => [c.textContent.trim(), ...Array(Math.max(0, (c.colSpan || 1) - 1)).fill('')]));
  downloadCsv(`overzicht-${slug(cls?.name ?? '')}-${slug(store.subject.name)}-${mode}.csv`, rows);
}
