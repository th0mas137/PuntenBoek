/** "Punten invoeren": EVA list (per period) + score grid (goals × students) for the selected EVA. */
import { h, mount, toast, openDialog, formDialog, confirmDialog, $$ } from '../dom.js';
import { post, patch, put, del } from '../api.js';
import {
  store, students, periodName, ancestors, goalLabel, score, setScore, isPending, testGoalIds, reloadSubject,
} from '../store.js';
import { band, fmt, fmtScore, avg, parseScore, parsePoints, toPoints, fmtDate, downloadCsv, slug } from '../util.js';
import { go } from '../main.js';

export function render(main, { subjectId, arg }) {
  const tests = store.tests;
  const test = store.testById.get(Number(arg)) ?? tests[tests.length ? lastUsedIndex() : -1];
  if (test && String(test.id) !== arg) history.replaceState(null, '', `#/invoer/${subjectId}/${test.id}`);

  const layout = h('div.layout', sidebar(test), h('section.card', test ? testPanel(test) : noTests()));
  mount(main, layout);
}

/** Default EVA: the last one that has scores (most likely the one being worked on), else the first. */
function lastUsedIndex() {
  let idx = 0;
  store.tests.forEach((t, i) => { if (hasScores(t.id)) idx = i; });
  return idx;
}
const hasScores = (tid) => [...store.scores.keys()].some((k) => k.startsWith(tid + '|'));

// ---- Sidebar ----------------------------------------------------------------------------------------
function sidebar(current) {
  const byPeriod = new Map(store.periods.map((p) => [p.id, []]));
  for (const t of store.tests) byPeriod.get(t.period_id)?.push(t);
  return h('aside.card.side', { 'aria-label': "EVA's" },
    h('div.head', h('h2.grow', "EVA's"), h('button.primary', { on: { click: () => editTest(null) } }, '+ Nieuw')),
    [...byPeriod].filter(([, list]) => list.length).map(([pid, list]) => [
      h('div.group', periodName(pid)),
      list.map((t) => h('a.item', {
        href: `#/invoer/${store.subjectId}/${t.id}`, 'aria-current': t.id === current?.id ? 'true' : null,
        title: t.title,
      }, h('span', { class: 'dot' + (hasScores(t.id) ? ' on' : '') }), h('span', t.title), t.test_date && h('span.meta', fmtDate(t.test_date)))),
    ]),
    !store.tests.length && h('p.pad.muted', "Nog geen EVA's."));
}

function noTests() {
  return h('div.empty', h('h2', "Nog geen EVA's voor dit vak"), h('p', 'Maak een eerste EVA (toets) aan om punten in te voeren.'),
    h('button.primary', { on: { click: () => editTest(null) } }, '+ Nieuwe EVA'));
}

// ---- Test panel -------------------------------------------------------------------------------------
function testPanel(test) {
  const goalIds = testGoalIds(test.id);
  const goals = store.goals.filter((g) => g.scorable && goalIds.has(g.id));
  const kids = students();
  const header = h('header',
    h('div.grow',
      h('h1', test.title),
      h('div.row.small.muted', h('span.badge.acc', periodName(test.period_id)), test.test_date && h('span', fmtDate(test.test_date)),
        h('span', `${goals.length} doel${goals.length === 1 ? '' : 'en'} · ${kids.length} leerlingen`))),
    h('button', { on: { click: () => pickGoals(test) } }, 'Doelen kiezen'),
    h('button', { on: { click: () => editTest(test) } }, 'Bewerken'),
    h('button.ghost', { title: 'Exporteer deze EVA als CSV', on: { click: () => exportTest(test, goals, kids) } }, 'CSV'));

  if (!kids.length) return [header, h('div.empty', h('p', 'Deze klas heeft nog geen leerlingen.'), h('a.btn', { href: '#/beheer/klassen' }, 'Leerlingen toevoegen'))];
  if (!goals.length) {
    return [header, h('div.empty', h('h2', 'Nog geen doelen gekozen'),
      h('p', 'Kies welke doelen deze EVA toetst; daarna kan je de punten invoeren.'),
      h('button.primary', { on: { click: () => pickGoals(test) } }, 'Doelen kiezen'))];
  }
  const filter = h('input', { type: 'search', placeholder: 'Zoek doel…', 'aria-label': 'Zoek doel', on: { input: (e) => filterRows(table, e.target.value) } });
  const table = grid(test, goals, kids);
  return [header,
    h('div.body.toolbar', legend(), maxPointsField(test, table), h('span.hint', h('kbd', '↑'), ' ', h('kbd', '↓'), ' ±0,5 · ', h('kbd', 'Enter'), ' volgende rij · ',
      h('kbd', 'Esc'), ' herstel · plakken uit Excel kan'), h('span.grow'), filter),
    h('div.table-wrap', table)];
}

export function legend() {
  return h('div.legend', { 'aria-label': 'Legende' },
    h('span.b1', '< 1,5'), h('span.b2', '1,5 – < 2,5'), h('span.b3', '2,5 – 3'), h('span.b4', '> 3 – < 4,5'), h('span.b5', '4,5 – 5'));
}

/** "Toets op [20] punten": total of this EVA (saved, shared). Filled in → the points row appears in the grid. */
function maxPointsField(test, table) {
  const input = h('input.num', { type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: 3, placeholder: '–', value: test.max_points ?? '' });
  input.addEventListener('change', async () => {
    const text = input.value.trim(), old = test.max_points;
    const max = text === '' ? null : Number(text);
    if (max !== null && !(Number.isInteger(max) && max >= 1 && max <= 200)) {
      toast('Geef het totaal als geheel getal van 1 tot 200, of maak leeg.', 'error');
      input.value = old ?? '';
      return;
    }
    if (max === old) return;
    const apply = (m) => { test.max_points = m; input.value = m ?? ''; table.refreshPoints(); };
    apply(max);
    try { await patch(`/tests/${test.id}`, { max_points: max }); } catch (e) {
      if (test.max_points === max) apply(old);
      toast(`Totaal niet opgeslagen: ${e.message}`, 'error');
    }
  });
  input.addEventListener('focus', () => input.select());
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    input.blur(); // saves
    $$('.pts input', table)[0]?.focus();
  });
  return h('label', { title: 'Vul het totaal van de toets in om punten per leerling in te geven; de score op 5 en de kleur volgen automatisch.' }, 'Toets op', input, 'punten');
}

function filterRows(table, q) {
  q = q.trim().toLowerCase();
  for (const tr of table.tBodies[0].rows) {
    if (tr.classList.contains('head')) continue;
    tr.hidden = q && !tr.dataset.search.includes(q);
  }
  // hide headings whose goals are all hidden
  const rows = [...table.tBodies[0].rows];
  rows.forEach((tr, i) => {
    if (!tr.classList.contains('head')) return;
    const d = Number(tr.dataset.depth);
    let visible = false;
    for (let j = i + 1; j < rows.length; j++) {
      const r = rows[j];
      if (r.classList.contains('head') && Number(r.dataset.depth) <= d) break;
      if (!r.classList.contains('head') && !r.hidden) { visible = true; break; }
    }
    tr.hidden = !visible;
  });
}

// ---- Grid ---------------------------------------------------------------------------------------------
function grid(test, goals, kids) {
  const vertical = kids.length > 12;
  const body = h('tbody');
  let prevPath = [];
  for (const g of goals) {
    const path = ancestors(g);
    path.forEach((a, d) => {
      if (prevPath[d]?.id === a.id) return;
      body.append(h('tr.head', { class: `d${Math.min(d, 2)}`, dataset: { depth: d } },
        h('td.g', { colspan: kids.length + 2, class: `ind${Math.min(d, 3)}` }, a.code && h('span.code', a.code), a.text)));
    });
    prevPath = path;
    const depth = Math.min(path.length, 3);
    body.append(h('tr', { dataset: { goal: g.id, search: goalLabel(g).toLowerCase() } },
      h('td.g', { class: depth ? `ind${depth}` : '' }, g.code && h('span.code', g.code), g.text,
        g.example && h('span.info', { title: 'Voorbeeld: ' + g.example, 'aria-label': 'Voorbeeld: ' + g.example }, 'i')),
      kids.map((s) => cell(test.id, g.id, s.id)),
      h('td.avg', { dataset: { rowavg: g.id } })));
  }
  const table = h('table.grid',
    h('thead', h('tr', h('th.g', 'Doel'), kids.map((s) => h('th', { class: vertical ? 'vert' : '', scope: 'col', title: s.name }, s.name)), h('th.avg', 'Gem.')),
      pointsRow(test, goals, kids, () => refreshAverages(ctx))),
    body,
    h('tfoot', h('tr', h('td.g', 'Gemiddelde leerling'), kids.map((s) => h('td.avg', { dataset: { colavg: s.id } })), h('td.avg', { dataset: { total: 1 } }))));
  const ctx = { test, goals, kids, table };
  table.refreshPoints = () => refreshPoints(ctx);
  table.addEventListener('input', (e) => onInput(e));
  table.addEventListener('change', (e) => commit(ctx, e.target));
  table.addEventListener('keydown', (e) => onKey(ctx, e));
  table.addEventListener('paste', (e) => onPaste(ctx, e));
  table.addEventListener('focusin', (e) => { if (e.target.matches('.cell input, .pts input')) e.target.select(); });
  refreshAverages(ctx);
  return table;
}

// ---- Points per learner ("Punten op 20"): shortcut that fills the score of every goal of the EVA ------------
function pointsRow(test, goals, kids, refresh) {
  const row = h('tr.points', h('td.g'), kids.map((s) => h('td.pts',
    h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', dataset: { s: s.id }, 'aria-label': `Punten ${s.name}` }))), h('td'));
  row.addEventListener('input', (e) => {
    const v = parsePoints(e.target.value, test.max_points);
    e.target.parentElement.className = 'pts ' + (Number.isNaN(v) ? 'invalid' : band(v));
  });
  row.addEventListener('change', async (e) => {
    const kid = kids.find((s) => s.id === +e.target.dataset.s);
    const value = parsePoints(e.target.value, test.max_points);
    const old = goals.map((g) => score(test.id, g.id, kid.id));
    if (Number.isNaN(value)) toast(`Geef punten van 0 tot ${test.max_points} (bv. 10,5), of met een eigen totaal (bv. 5/7).`, 'error');
    // Goals scored one by one would be lost: ask first.
    else if (!sameScore(old) && !(await confirmDialog(
      `${kid.name} heeft al aparte scores per doel in deze EVA. Alle ${goals.length} doelen vervangen door ${fmtScore(value)}?`, { ok: 'Vervangen' }))) { /* keep */ }
    else goals.forEach((g, i) => { if (old[i] !== value) { setScore(test.id, g.id, kid.id, value); showScore(row.closest('table'), g.id, kid.id, value); } });
    refresh();
  });
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const inputs = $$('input', row);
      const next = inputs[inputs.indexOf(e.target) + (e.shiftKey ? -1 : 1)];
      e.target.blur(); // saves; may open the question above, which then keeps the focus
      if (!document.querySelector('dialog[open]')) next?.focus();
    } else if (e.key === 'Escape') {
      refresh();
      e.target.select();
    }
  });
  return row;
}

const sameScore = (scores) => scores.every((v) => v === scores[0]);

function showScore(table, g, s, v) {
  const input = table.querySelector(`.cell input[data-g="${g}"][data-s="${s}"]`);
  input.value = fmtScore(v);
  input.parentElement.className = 'cell ' + band(v);
}

/** Points follow from the scores, so they stay right when a score is changed in the grid. */
function refreshPoints({ test, goals, table }) {
  const max = test.max_points, row = table.querySelector('tr.points');
  row.hidden = !max;
  if (!max) return;
  row.cells[0].textContent = `Punten op ${max}`;
  for (const input of $$('input', row)) {
    const scores = goals.map((g) => score(test.id, g.id, +input.dataset.s));
    const same = sameScore(scores), v = same ? scores[0] : null;
    input.value = v == null ? '' : fmtScore(toPoints(v, max));
    input.placeholder = same ? '' : '≠';
    input.title = same ? '' : 'Verschillende scores per doel';
    input.parentElement.className = 'pts ' + band(v);
  }
}

function cell(t, g, s) {
  const v = score(t, g, s);
  return h('td.cell', { class: band(v) + (isPending(t, g, s) ? ' pending' : '') },
    h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: fmtScore(v), dataset: { t, g, s }, 'aria-label': 'Score' }));
}

function onInput(e) {
  const input = e.target;
  if (!input.matches('.cell input')) return;
  const v = parseScore(input.value);
  input.parentElement.className = 'cell ' + (Number.isNaN(v) ? 'invalid' : band(v));
}

function commit(ctx, input, value = parseScore(input.value)) {
  if (!input.matches?.('.cell input')) return;
  const { t, g, s } = input.dataset;
  const old = score(+t, +g, +s);
  if (Number.isNaN(value)) {
    toast('Geef een score van 0 tot 5 (bv. 3,5) of punten op een totaal (bv. 14/20).', 'error');
    input.value = fmtScore(old);
    input.parentElement.className = 'cell ' + band(old);
    return;
  }
  input.value = fmtScore(value);
  input.parentElement.className = 'cell ' + band(value);
  if (value === old) return;
  setScore(+t, +g, +s, value);
  refreshAverages(ctx);
}

function move(ctx, input, dRow, dCol) {
  const inputs = $$('.cell input', ctx.table).filter((i) => !i.closest('tr').hidden);
  const cols = ctx.kids.length;
  const i = inputs.indexOf(input);
  const target = inputs[i + dRow * cols + dCol];
  if (target) target.focus();
}

function onKey(ctx, e) {
  const input = e.target;
  if (!input.matches('.cell input')) return;
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    const cur = parseScore(input.value);
    const base = Number.isNaN(cur) || cur == null ? (e.key === 'ArrowUp' ? -0.5 : 0.5) : cur;
    const next = Math.min(5, Math.max(0, Math.round((base + (e.key === 'ArrowUp' ? 0.5 : -0.5)) * 2) / 2));
    commit(ctx, input, next);
    input.select();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    commit(ctx, input);
    move(ctx, input, e.shiftKey ? -1 : 1, 0);
  } else if (e.key === 'Escape') {
    const { t, g, s } = input.dataset;
    const v = score(+t, +g, +s);
    input.value = fmtScore(v);
    input.parentElement.className = 'cell ' + band(v);
    input.select();
  } else if ((e.key === 'ArrowLeft' && input.selectionStart === 0 && input.selectionEnd === 0) ||
             (e.key === 'ArrowRight' && input.selectionStart === input.value.length)) {
    e.preventDefault();
    move(ctx, input, 0, e.key === 'ArrowLeft' ? -1 : 1);
  }
}

/** Paste a block (e.g. copied from Excel) starting at the focused cell: rows = goals, columns = students. */
function onPaste(ctx, e) {
  const input = e.target;
  if (!input.matches('.cell input')) return;
  const text = e.clipboardData.getData('text');
  if (!/[\t\n]/.test(text.trim())) return; // single value: normal paste
  e.preventDefault();
  // Excel copies cells as tab/newline separated text; keep blank cells/rows so positions stay aligned.
  const rows = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map((r) => r.split('\t'));
  const visible = ctx.goals.filter((g) => !ctx.table.querySelector(`tr[data-goal="${g.id}"]`).hidden);
  const r0 = visible.findIndex((g) => g.id === +input.dataset.g);
  const c0 = ctx.kids.findIndex((s) => s.id === +input.dataset.s);
  let ok = 0, bad = 0;
  rows.forEach((row, ri) => row.forEach((txt, ci) => {
    const g = visible[r0 + ri], s = ctx.kids[c0 + ci];
    if (!g || !s) return;
    if (txt.trim() === '') return; // blank cell in the copied block: leave as is
    const v = parseScore(txt);
    if (Number.isNaN(v)) { bad++; return; }
    const inp = ctx.table.querySelector(`.cell input[data-g="${g.id}"][data-s="${s.id}"]`);
    commit(ctx, inp, v);
    ok++;
  }));
  toast(`${ok} score${ok === 1 ? '' : 's'} geplakt` + (bad ? `, ${bad} ongeldige waarde(n) overgeslagen` : ''), bad ? 'error' : 'info');
}

function refreshAverages({ test, goals, kids, table }) {
  const show = (el, v) => { el.textContent = fmt(v); el.className = 'avg ' + band(v); };
  for (const g of goals) show(table.querySelector(`[data-rowavg="${g.id}"]`), avg(kids.map((s) => score(test.id, g.id, s.id))));
  for (const s of kids) show(table.querySelector(`[data-colavg="${s.id}"]`), avg(goals.map((g) => score(test.id, g.id, s.id))));
  show(table.querySelector('[data-total]'), avg(goals.flatMap((g) => kids.map((s) => score(test.id, g.id, s.id)))));
  refreshPoints({ test, goals, table });
}

// ---- Dialogs ------------------------------------------------------------------------------------------
async function editTest(test) {
  if (!store.periods.length) { toast('Maak eerst een periode aan in Beheer.', 'error'); return; }
  const values = await formDialog(test ? 'EVA bewerken' : 'Nieuwe EVA', [
    { name: 'title', label: 'Naam', value: test?.title ?? '', required: true, max: 200 },
    { name: 'period_id', label: 'Periode', type: 'select', value: test?.period_id ?? store.periods.at(-1).id, options: store.periods.map((p) => ({ value: p.id, label: p.name })) },
    { name: 'test_date', label: 'Datum (optioneel)', type: 'date', value: test?.test_date ?? '' },
  ], { ok: test ? 'Opslaan' : 'Aanmaken' });
  if (!values) return;
  const body = { title: values.title, period_id: Number(values.period_id), test_date: values.test_date || null };
  try {
    if (test) {
      await patch(`/tests/${test.id}`, body);
      await reloadSubject();
      go('invoer', store.subjectId, test.id);
    } else {
      const { id } = await post(`/subjects/${store.subjectId}/tests`, body);
      await reloadSubject();
      go('invoer', store.subjectId, id);
      pickGoals(store.testById.get(id));
    }
  } catch (e) { toast(e.message, 'error'); }
}

/** Dialog: choose the goals of an EVA (tree with checkboxes; scored goals stay locked). */
async function pickGoals(test) {
  const selected = new Set(testGoalIds(test.id));
  const locked = new Set([...store.scores.keys()].filter((k) => k.startsWith(test.id + '|')).map((k) => +k.split('|')[1]));
  const search = h('input', { type: 'search', placeholder: 'Zoek doel of code…', 'aria-label': 'Zoek doel', autofocus: true });
  const counter = h('span.muted.small');
  const items = [];
  const list = h('ul.tree', store.goals.map((g) => {
    const indent = `ind${Math.min(g.depth, 3)}`;
    if (!g.scorable) {
      const toggle = h('button.ghost.small', { type: 'button', title: 'Alle doelen onder deze titel (de)selecteren', on: { click: () => {
        const sub = items.filter((it) => it.under.has(g.id) && !it.li.hidden && !it.box.disabled);
        const on = !sub.every((it) => it.box.checked);
        sub.forEach((it) => { it.box.checked = on; on ? selected.add(it.goal.id) : selected.delete(it.goal.id); });
        count();
      } } }, 'alles');
      const li = h('li.t-head', { class: indent }, g.code && h('span.code', g.code), g.text, ' ', toggle);
      items.push({ li, goal: g, head: true });
      return li;
    }
    const box = h('input', { type: 'checkbox', checked: selected.has(g.id) || locked.has(g.id), disabled: locked.has(g.id),
      on: { change: (e) => { e.target.checked ? selected.add(g.id) : selected.delete(g.id); count(); } } });
    const li = h('li', { class: indent }, h('label', box, h('span', g.code && h('span.code', g.code), g.text,
      locked.has(g.id) && h('span.badge', { title: 'Heeft scores in deze EVA' }, 'heeft scores'),
      g.example && h('div.small.muted', 'Bv. ' + g.example))));
    items.push({ li, goal: g, box, under: new Set(ancestors(g).map((a) => a.id)) });
    return li;
  }));
  const count = () => { counter.textContent = `${new Set([...selected, ...locked]).size} geselecteerd`; };
  count();
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    for (const it of items) if (!it.head) it.li.hidden = q && !goalLabel(it.goal).toLowerCase().includes(q);
    for (const it of items) if (it.head) it.li.hidden = q && !items.some((x) => !x.head && !x.li.hidden && x.under.has(it.goal.id));
  });
  if (!store.goals.some((g) => g.scorable)) {
    await openDialog({ title: 'Doelen kiezen', body: h('div', h('p', 'Dit vak heeft nog geen scorebare doelen.'), h('a.btn', { href: '#/beheer/doelen' }, 'Doelen beheren')) });
    return;
  }
  const ok = await openDialog({
    title: `Doelen van “${test.title}”`, wide: true,
    body: h('div', h('div.row', search, counter), h('p.hint', 'Doelen met scores in deze EVA blijven aangevinkt. Titels groeperen de doelen.'), list),
    actions: [{ label: 'Annuleren', value: false }, {
      label: 'Opslaan', primary: true, onClick: async () => {
        try {
          await put(`/tests/${test.id}/goals`, { goal_ids: [...new Set([...selected, ...locked])] });
          return true;
        } catch (e) { toast(e.message, 'error'); return false; }
      },
    }],
  });
  if (ok) { await reloadSubject(); go('invoer', store.subjectId, test.id); }
}

function exportTest(test, goals, kids) {
  const rows = [['Doel', ...kids.map((s) => s.name), 'Gemiddelde']];
  for (const g of goals) {
    const vals = kids.map((s) => score(test.id, g.id, s.id));
    rows.push([goalLabel(g), ...vals.map(fmtScore), fmt(avg(vals))]);
  }
  const sub = store.classes.flatMap((c) => c.subjects.map((s) => ({ c, s }))).find((x) => x.s.id === store.subjectId);
  downloadCsv(`${slug(sub.c.name)}-${slug(sub.s.name)}-${slug(test.title)}.csv`, rows);
}

// Deleting an EVA lives in Beheer (with recycle bin); exported for reuse there.
export async function deleteTest(test) {
  if (!(await confirmDialog(`EVA “${test.title}” verwijderen? Je kan ze terugzetten via Beheer → Prullenbak.`, { ok: 'Verwijderen', danger: true }))) return false;
  await del(`/tests/${test.id}`);
  return true;
}
