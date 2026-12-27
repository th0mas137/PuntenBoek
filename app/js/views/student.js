/** "Per leerling": one student, goals × EVA's (editable), with per-period and overall averages. */
import { h, mount, toast } from '../dom.js';
import { store, students, periodName, ancestors, goalLabel, score, setScore } from '../store.js';
import { band, fmt, fmtScore, avg, parseScore, fmtDate } from '../util.js';
import { go } from '../main.js';
import { legend } from './entry.js';

let showAll = false;

export function render(main, { subjectId, arg }) {
  const kids = students();
  if (!kids.length) {
    mount(main, h('div.card', h('div.empty', h('h2', 'Nog geen leerlingen'), h('a.btn', { href: '#/beheer/klassen' }, 'Leerlingen toevoegen'))));
    return;
  }
  const idx = Math.max(0, kids.findIndex((s) => s.id === Number(arg)));
  const kid = kids[idx];
  if (String(kid.id) !== arg) history.replaceState(null, '', `#/leerling/${subjectId}/${kid.id}`);

  const side = h('aside.card.side', { 'aria-label': 'Leerlingen' }, h('div.head', h('h2', 'Leerlingen')),
    kids.map((s) => h('a.item', { href: `#/leerling/${subjectId}/${s.id}`, 'aria-current': s.id === kid.id ? 'true' : null }, s.name)));
  mount(main, h('div.layout', side, h('section.card', panel(kid, kids, idx))));
}

function panel(kid, kids, idx) {
  const tests = store.tests;
  const linked = new Set(tests.flatMap((t) => [...(store.testGoals.get(t.id) ?? [])]));
  const scored = new Set(store.goals.filter((g) => tests.some((t) => score(t.id, g.id, kid.id) != null)).map((g) => g.id));
  const goals = store.goals.filter((g) => g.scorable && (showAll || linked.has(g.id) || scored.has(g.id)));
  const nav = (d) => go('leerling', store.subjectId, kids[(idx + d + kids.length) % kids.length].id);

  const all = (pid) => avg(goals.flatMap((g) => tests.filter((t) => pid == null || t.period_id === pid).map((t) => score(t.id, g.id, kid.id))));
  const chips = h('div.row',
    h('span.badge', 'Totaal'), h('span', { class: 'badge ' + band(all(null)) }, fmt(all(null)) || '–'),
    store.periods.filter((p) => tests.some((t) => t.period_id === p.id)).map((p) => [h('span.badge', p.name), h('span', { class: 'badge ' + band(all(p.id)) }, fmt(all(p.id)) || '–')]));

  const header = h('header',
    h('button.icon', { title: 'Vorige leerling', 'aria-label': 'Vorige leerling', on: { click: () => nav(-1) } }, '◀'),
    h('div.grow', h('h1', kid.name), chips),
    h('button.icon', { title: 'Volgende leerling', 'aria-label': 'Volgende leerling', on: { click: () => nav(1) } }, '▶'),
    h('label', h('input', { type: 'checkbox', checked: showAll, on: { change: (e) => { showAll = e.target.checked; go('leerling', store.subjectId, kid.id); } } }), 'Alle doelen'),
    h('a.btn', { href: `#/rapport/${store.subjectId}/${kid.id}` }, 'Rapport'));

  if (!tests.length) return [header, h('div.empty', "Nog geen EVA's voor dit vak.")];
  if (!goals.length) return [header, h('div.empty', 'Nog geen doelen gekoppeld aan EVA\'s. Vink "Alle doelen" aan om toch punten in te voeren.')];
  const table = grid(kid, goals, tests);
  return [header, h('div.body.toolbar', legend(), h('span.hint', h('kbd', '↑'), ' ', h('kbd', '↓'), ' ±0,5 · ', h('kbd', 'Enter'), ' volgende rij')), h('div.table-wrap', table)];
}

function grid(kid, goals, tests) {
  const periods = store.periods.map((p) => ({ p, tests: tests.filter((t) => t.period_id === p.id) })).filter((x) => x.tests.length);
  const body = h('tbody');
  let prev = [];
  for (const g of goals) {
    const path = ancestors(g);
    path.forEach((a, d) => {
      if (prev[d]?.id === a.id) return;
      body.append(h('tr.head', { class: `d${Math.min(d, 2)}` }, h('td.g', { colspan: tests.length + 2, class: `ind${Math.min(d, 3)}` }, a.code && h('span.code', a.code), a.text)));
    });
    prev = path;
    const inTest = (t) => store.testGoals.get(t.id)?.has(g.id);
    body.append(h('tr',
      h('td.g', { class: path.length ? `ind${Math.min(path.length, 3)}` : '' }, g.code && h('span.code', g.code), g.text,
        g.example && h('span.info', { title: 'Voorbeeld: ' + g.example }, 'i')),
      tests.map((t) => {
        const v = score(t.id, g.id, kid.id);
        return h('td.cell', { class: band(v), title: inTest(t) ? null : 'Doel hoort (nog) niet bij deze EVA' },
          h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: fmtScore(v), dataset: { t: t.id, g: g.id }, 'aria-label': `${goalLabel(g)} – ${t.title}` }));
      }),
      h('td.avg', { dataset: { rowavg: g.id } })));
  }
  const table = h('table.grid',
    h('thead',
      h('tr', h('th.g', { rowspan: 2 }, 'Doel'), periods.map(({ p, tests: ts }) => h('th', { colspan: ts.length }, p.name)), h('th.avg', { rowspan: 2 }, 'Gem.')),
      h('tr', tests.map((t) => h('th.vert', { title: t.title + (t.test_date ? ' – ' + fmtDate(t.test_date) : '') }, t.title.length > 28 ? t.title.slice(0, 27) + '…' : t.title)))),
    body,
    h('tfoot', h('tr', h('td.g', 'Gemiddelde EVA'), tests.map((t) => h('td.avg', { dataset: { colavg: t.id } })), h('td.avg', { dataset: { total: 1 } }))));

  const refresh = () => {
    const show = (el, v) => { el.textContent = fmt(v); el.className = 'avg ' + band(v); };
    for (const g of goals) show(table.querySelector(`[data-rowavg="${g.id}"]`), avg(tests.map((t) => score(t.id, g.id, kid.id))));
    for (const t of tests) show(table.querySelector(`[data-colavg="${t.id}"]`), avg(goals.map((g) => score(t.id, g.id, kid.id))));
    show(table.querySelector('[data-total]'), avg(goals.flatMap((g) => tests.map((t) => score(t.id, g.id, kid.id)))));
  };
  const commit = (input, value = parseScore(input.value)) => {
    const t = +input.dataset.t, g = +input.dataset.g, old = score(t, g, kid.id);
    if (Number.isNaN(value)) { toast('Geef een score van 0 tot 5 (bv. 3,5) of punten op een totaal (bv. 14/20).', 'error'); value = old; }
    input.value = fmtScore(value);
    input.parentElement.className = 'cell ' + band(value);
    if (value !== old) { setScore(t, g, kid.id, value); refresh(); }
  };
  table.addEventListener('change', (e) => e.target.matches('.cell input') && commit(e.target));
  table.addEventListener('focusin', (e) => e.target.matches('.cell input') && e.target.select());
  table.addEventListener('input', (e) => {
    if (!e.target.matches('.cell input')) return;
    const v = parseScore(e.target.value);
    e.target.parentElement.className = 'cell ' + (Number.isNaN(v) ? 'invalid' : band(v));
  });
  table.addEventListener('keydown', (e) => {
    const input = e.target;
    if (!input.matches('.cell input')) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const cur = parseScore(input.value);
      const base = Number.isNaN(cur) || cur == null ? (e.key === 'ArrowUp' ? -0.5 : 0.5) : cur;
      commit(input, Math.min(5, Math.max(0, Math.round((base + (e.key === 'ArrowUp' ? 0.5 : -0.5)) * 2) / 2)));
      input.select();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      commit(input);
      const inputs = [...table.querySelectorAll('.cell input')];
      inputs[inputs.indexOf(input) + (e.shiftKey ? -1 : 1) * tests.length]?.focus();
    }
  });
  refresh();
  return table;
}
