/**
 * "Beheer": central management of klassen & leerlingen, vakken, doelen (tree), EVA's, periodes and the
 * prullenbak. Route: #/beheer/<section>/<arg>. Every change goes through the API, then refreshAll() + re-render.
 */
import { h, mount, toast, openDialog, formDialog, confirmDialog } from '../dom.js';
import { get, post, patch, del } from '../api.js';
import { store, allSubjects, loadSubject, goalLabel } from '../store.js';
import { parseTable, fmtDate } from '../util.js';
import { go, refreshAll } from '../main.js';

const SECTIONS = [
  ['klassen', 'Klassen & leerlingen'],
  ['vakken', 'Vakken'],
  ['doelen', 'Doelen'],
  ['evas', "EVA's"],
  ['periodes', 'Periodes'],
  ['prullenbak', 'Prullenbak'],
];
const TYPE_LABEL = { classes: 'Klas', students: 'Leerling', subjects: 'Vak', periods: 'Periode', goals: 'Doel', tests: 'EVA' };

let ctx = null; // { main, section, arg }
let token = 0;  // bumped on every render and on leave: a slow, outdated render must not mount

export async function render(main, { section, arg }) {
  section = SECTIONS.some(([k]) => k === section) ? section : 'klassen';
  const mine = ++token;
  ctx = { main, section, arg };
  const nav = h('nav.subnav', { 'aria-label': 'Beheer' }, SECTIONS.map(([k, label]) =>
    h('a', { href: `#/beheer/${k}`, 'aria-current': k === section ? 'page' : null }, label)));
  const content = await VIEWS[section](arg);
  // Newer render started, or the user left Beheer while this one was loading.
  if (mine !== token || !location.hash.startsWith('#/beheer')) return;
  mount(main, nav, content);
  return () => { token++; ctx = null; };
}

const rerender = () => ctx && render(ctx.main, { section: ctx.section, arg: ctx.arg });

/** Run an API action, then reload structure and re-render; errors become a toast. */
async function act(fn, { reload = true } = {}) {
  try {
    const r = await fn();
    if (r === false) return;
    if (reload) await refreshAll();
    await rerender();
  } catch (e) {
    toast(e.message || String(e), 'error');
  }
}

const reorder = (type, ids) => post('/reorder', { type, ids });

// ---- Small UI helpers ------------------------------------------------------------------------------
function iconBtn(symbol, label, onClick, { disabled = false, danger = false } = {}) {
  return h('button.icon', { type: 'button', class: danger ? 'danger' : 'ghost', title: label, 'aria-label': label, disabled, on: { click: onClick } }, symbol);
}

/** ▲▼ buttons that move item at index i within ids, then call save(newIds). */
function moveBtns(ids, i, save, what = 'item') {
  const mv = (d) => {
    const next = [...ids];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    act(() => save(next));
  };
  return [
    iconBtn('▲', `${what} omhoog`, () => mv(-1), { disabled: i === 0 }),
    iconBtn('▼', `${what} omlaag`, () => mv(1), { disabled: i === ids.length - 1 }),
  ];
}

function section(title, intro, ...body) {
  return h('section.card',
    h('div.head', h('div.grow', h('h2', title), intro && h('p.hint', intro))),
    ...body);
}

function emptyState(text, button) {
  return h('div.empty', h('p', text), button);
}

async function askName(title, value = '', label = 'Naam', max = 100) {
  const v = await formDialog(title, [{ name: 'name', label, value, required: true, max }]);
  return v ? v.name.trim() : null;
}

function subjectPicker(selectedId, onPick) {
  const subs = allSubjects();
  return h('label', h('span', 'Vak'),
    h('select', { 'aria-label': 'Vak', on: { change: (e) => onPick(Number(e.target.value)) } },
      store.classes.filter((c) => c.subjects.length).map((c) => h('optgroup', { label: c.name },
        c.subjects.map((s) => h('option', { value: s.id, selected: s.id === selectedId }, `${c.name} · ${s.name}`))))),
    !subs.length && h('span.muted', '(nog geen vakken)'));
}

/** Resolve the subject for doelen/evas: route arg, else current, else first. Loads it into the store. */
async function pickSubject(arg) {
  const subs = allSubjects();
  const id = [Number(arg), store.subjectId, subs[0]?.id].find((x) => x && subs.some((s) => s.id === x));
  if (!id) return null;
  await loadSubject(id, { force: store.subjectId !== id });
  return id;
}

// ---- Klassen & leerlingen --------------------------------------------------------------------------
async function viewClasses(arg) {
  const classes = store.classes;
  const sel = classes.find((c) => c.id === Number(arg)) ?? classes[0];
  const ids = classes.map((c) => c.id);

  const classList = section('Klassen', 'Een klas groepeert leerlingen; vakken horen bij een klas.',
    h('div.body.toolbar', h('button.primary', { on: { click: addClass } }, '+ Klas')),
    classes.length
      ? h('ul.list', classes.map((c, i) => h('li', { class: c.id === sel?.id ? 'sel' : '' },
        h('a.grow', { href: `#/beheer/klassen/${c.id}` }, c.name),
        h('span.badge', `${c.students.length} lln`), h('span.badge', `${c.subjects.length} vak${c.subjects.length === 1 ? '' : 'ken'}`),
        moveBtns(ids, i, (n) => reorder('classes', n), 'Klas'),
        iconBtn('✎', `Klas ${c.name} hernoemen`, () => act(async () => {
          const name = await askName('Klas hernoemen', c.name);
          if (!name) return false;
          await patch(`/classes/${c.id}`, { name });
        })),
        iconBtn('🗑', `Klas ${c.name} verwijderen`, () => act(async () => {
          if (!(await confirmDialog(`Klas “${c.name}” verwijderen? Ook de leerlingen en vakken van deze klas verdwijnen uit beeld. Je kan alles terugzetten via Prullenbak.`, { ok: 'Verwijderen', danger: true }))) return false;
          await del(`/classes/${c.id}`);
        }), { danger: true }))))
      : emptyState('Nog geen klassen.', h('button.primary', { on: { click: addClass } }, '+ Klas')));

  const studentList = sel && section(`Leerlingen – ${sel.name}`, 'Volgorde hier = volgorde in het puntenboek.',
    h('div.body.toolbar',
      h('button.primary', { on: { click: () => addStudent(sel) } }, '+ Leerling'),
      h('button', { on: { click: () => importStudents(sel) } }, 'Importeren (plakken/CSV)')),
    sel.students.length
      ? h('ul.list', sel.students.map((s, i, arr) => h('li',
        h('span.muted.small', String(i + 1)), h('span.grow', s.name),
        moveBtns(arr.map((x) => x.id), i, (n) => reorder('students', n), 'Leerling'),
        iconBtn('✎', `${s.name} hernoemen`, () => act(async () => {
          const name = await askName('Leerling hernoemen', s.name);
          if (!name) return false;
          await patch(`/students/${s.id}`, { name });
        })),
        iconBtn('🗑', `${s.name} verwijderen`, () => act(async () => {
          if (!(await confirmDialog(`Leerling “${s.name}” verwijderen? De scores blijven bewaard; je kan de leerling terugzetten via Prullenbak.`, { ok: 'Verwijderen', danger: true }))) return false;
          await del(`/students/${s.id}`);
        }), { danger: true }))))
      : emptyState('Nog geen leerlingen in deze klas.', h('button', { on: { click: () => importStudents(sel) } }, 'Leerlingen importeren')));

  return h('div.cols', classList, studentList);
}

function addClass() {
  act(async () => {
    const name = await askName('Nieuwe klas');
    if (!name) return false;
    const { id } = await post('/classes', { name });
    ctx.arg = String(id);
    history.replaceState(null, '', `#/beheer/klassen/${id}`);
  });
}

function addStudent(cls) {
  act(async () => {
    const name = await askName(`Leerling toevoegen aan ${cls.name}`);
    if (!name) return false;
    await post(`/classes/${cls.id}/students`, { names: [name] });
  });
}

async function importStudents(cls) {
  const area = h('textarea', { placeholder: 'Plak hier de namen: één per regel, of kopieer een kolom uit Excel.\nBij meerdere kolommen wordt de eerste kolom gebruikt.', autofocus: true, 'aria-label': 'Namen' });
  const skip = h('input', { type: 'checkbox' });
  const preview = h('p.hint', 'Nog niets geplakt.');
  const file = h('input', { type: 'file', accept: '.csv,.txt,text/csv,text/plain', 'aria-label': 'CSV-bestand' });
  const names = () => {
    const rows = parseTable(area.value).map((r) => r[0]).filter(Boolean);
    return (skip.checked ? rows.slice(1) : rows).map((n) => n.slice(0, 100));
  };
  const update = () => {
    const first = parseTable(area.value)[0]?.[0] ?? '';
    if (/^(naam|namen|leerling|leerlingen|name|voornaam)$/i.test(first)) skip.checked = true;
    const n = names();
    preview.textContent = n.length ? `${n.length} leerling(en): ${n.slice(0, 5).join(', ')}${n.length > 5 ? ', …' : ''}` : 'Nog niets geplakt.';
  };
  area.addEventListener('input', update);
  skip.addEventListener('change', update);
  file.addEventListener('change', async () => { if (file.files[0]) { area.value = await file.files[0].text(); update(); } });
  const ok = await openDialog({
    title: `Leerlingen importeren in ${cls.name}`,
    body: h('div', area, h('div.row', h('label', skip, 'Eerste rij is een kop (overslaan)'), h('span.grow'), file), preview),
    actions: [{ label: 'Annuleren', value: false }, {
      label: 'Importeren', primary: true, onClick: async () => {
        const list = names();
        if (!list.length) { toast('Plak eerst een lijst met namen.', 'error'); return false; }
        try {
          for (let i = 0; i < list.length; i += 200) await post(`/classes/${cls.id}/students`, { names: list.slice(i, i + 200) });
          toast(`${list.length} leerling(en) toegevoegd.`);
          return true;
        } catch (e) { toast(e.message, 'error'); return false; }
      },
    }],
  });
  if (ok) act(async () => {});
}

// ---- Vakken ----------------------------------------------------------------------------------------
async function viewSubjects() {
  if (!store.classes.length) {
    return section('Vakken', 'Een vak hoort bij een klas en heeft eigen doelen en EVA\'s.',
      emptyState('Maak eerst een klas aan.', h('a.btn.primary', { href: '#/beheer/klassen' }, 'Naar Klassen')));
  }
  return section('Vakken', 'Een vak hoort bij een klas en heeft eigen doelen en EVA\'s.',
    h('div.body.toolbar', h('button.primary', { on: { click: () => addSubject() } }, '+ Vak')),
    store.classes.map((c) => [
      h('div.body', h('h3', c.name)),
      c.subjects.length
        ? h('ul.list', c.subjects.map((s, i, arr) => h('li',
          h('span.grow', s.name),
          h('a.btn.ghost.small', { href: `#/beheer/doelen/${s.id}` }, 'Doelen'),
          h('a.btn.ghost.small', { href: `#/beheer/evas/${s.id}` }, "EVA's"),
          moveBtns(arr.map((x) => x.id), i, (n) => reorder('subjects', n), 'Vak'),
          iconBtn('✎', `Vak ${s.name} hernoemen`, () => act(async () => {
            const name = await askName('Vak hernoemen', s.name);
            if (!name) return false;
            await patch(`/subjects/${s.id}`, { name });
          })),
          iconBtn('🗑', `Vak ${s.name} verwijderen`, () => act(async () => {
            if (!(await confirmDialog(`Vak “${c.name} · ${s.name}” verwijderen? Doelen, EVA's en scores blijven bewaard en zijn terug te zetten via Prullenbak.`, { ok: 'Verwijderen', danger: true }))) return false;
            await del(`/subjects/${s.id}`);
          }), { danger: true }))))
        : h('p.body.muted', 'Nog geen vakken in deze klas.', ' ', h('button.ghost', { on: { click: () => addSubject(c.id) } }, '+ Vak toevoegen')),
    ]));
}

function addSubject(classId) {
  act(async () => {
    const v = await formDialog('Nieuw vak', [
      { name: 'class_id', label: 'Klas', type: 'select', value: classId ?? store.classes[0].id, options: store.classes.map((c) => ({ value: c.id, label: c.name })) },
      { name: 'name', label: 'Naam', required: true, max: 100 },
    ], { ok: 'Aanmaken' });
    if (!v) return false;
    await post(`/classes/${Number(v.class_id)}/subjects`, { name: v.name.trim() });
  });
}

// ---- Doelen ----------------------------------------------------------------------------------------
const siblingsOf = (g) => (g.parent_id && store.goalById.has(g.parent_id)
  ? store.goalById.get(g.parent_id).children
  : store.goals.filter((x) => !x.parent_id || !store.goalById.has(x.parent_id)));
const countDescendants = (g) => g.children.reduce((n, c) => n + 1 + countDescendants(c), 0);

async function viewGoals(arg) {
  const sid = await pickSubject(arg);
  const intro = 'Titels (categorieën) groeperen doelen; doelen en subdoelen zijn scorebaar. Gebruik ← → om in te springen.';
  if (!sid) return section('Doelen', intro, emptyState('Maak eerst een vak aan.', h('a.btn.primary', { href: '#/beheer/vakken' }, 'Naar Vakken')));

  const filter = h('input', { type: 'search', placeholder: 'Zoek doel of code…', 'aria-label': 'Zoek doel' });
  const list = h('ul.list', store.goals.map((g) => goalRow(g)));
  filter.addEventListener('input', () => {
    const q = filter.value.trim().toLowerCase();
    for (const li of list.children) li.hidden = q && !li.dataset.search.includes(q);
  });
  const scorable = store.goals.filter((g) => g.scorable).length;
  return section('Doelen', intro,
    h('div.body.toolbar',
      subjectPicker(sid, (id) => go('beheer', 'doelen', id)),
      h('span.badge', `${store.goals.length - scorable} titels · ${scorable} doelen`),
      h('span.grow'),
      filter,
      h('button', { on: { click: () => addGoal(null, false) } }, '+ Titel'),
      h('button.primary', { on: { click: () => addGoal(null, true) } }, '+ Doel'),
      h('button', { on: { click: () => importGoals(sid) } }, 'Importeren')),
    store.goals.length ? list : emptyState('Dit vak heeft nog geen doelen.', h('button', { on: { click: () => importGoals(sid) } }, 'Doelen importeren uit Excel/CSV')));
}

function goalRow(g) {
  const sibs = siblingsOf(g);
  const i = sibs.findIndex((x) => x.id === g.id);
  const parent = store.goalById.get(g.parent_id);
  const indent = Math.min(g.depth, 3);
  return h('li', { dataset: { search: goalLabel(g).toLowerCase() } },
    h('div.grow', { class: indent ? `ind${indent}` : '' },
      g.scorable ? null : h('span.badge', 'titel'), ' ',
      g.code && h('span.code', g.code),
      g.scorable ? h('span', g.text) : h('strong', g.text),
      g.example && h('div.small.muted', 'Bv. ' + g.example)),
    moveBtns(sibs.map((x) => x.id), i, (n) => reorder('goals', n), 'Doel'),
    iconBtn('←', 'Uitspringen (niveau hoger)', () => outdent(g, parent), { disabled: !parent }),
    iconBtn('→', 'Inspringen (onder het vorige item)', () => act(() => patch(`/goals/${g.id}`, { parent_id: sibs[i - 1].id })), { disabled: i === 0 }),
    iconBtn('+', 'Subdoel toevoegen', () => addGoal(g, true)),
    iconBtn('✎', 'Bewerken', () => editGoal(g)),
    iconBtn('🗑', 'Verwijderen', () => deleteGoal(g), { danger: true }));
}

function outdent(g, parent) {
  act(async () => {
    const newParent = parent.parent_id && store.goalById.has(parent.parent_id) ? parent.parent_id : null;
    await patch(`/goals/${g.id}`, { parent_id: newParent });
    // Place it right after its old parent among the new siblings.
    const sibs = siblingsOf(parent).map((x) => x.id).filter((id) => id !== g.id);
    sibs.splice(sibs.indexOf(parent.id) + 1, 0, g.id);
    await reorder('goals', sibs);
  });
}

const goalFields = (g = {}, scorable = true) => [
  { name: 'code', label: 'Code (optioneel)', value: g.code ?? '', max: 40 },
  { name: 'text', label: 'Omschrijving', type: 'textarea', value: g.text ?? '', max: 1000, required: true },
  { name: 'example', label: 'Voorbeeld (optioneel)', type: 'textarea', value: g.example ?? '', max: 2000 },
  { name: 'scorable', label: 'Scorebaar (uitvinken = titel/categorie)', type: 'checkbox', value: g.scorable ?? scorable },
];

function addGoal(parent, scorable) {
  act(async () => {
    const v = await formDialog(parent ? `Subdoel onder “${parent.text.slice(0, 50)}”` : (scorable ? 'Nieuw doel' : 'Nieuwe titel'), goalFields({}, scorable), { ok: 'Toevoegen', wide: true });
    if (!v) return false;
    await post(`/subjects/${store.subjectId}/goals`, { parent_id: parent?.id ?? null, code: v.code.trim(), text: v.text.trim(), example: v.example.trim(), scorable: v.scorable });
  });
}

function editGoal(g) {
  act(async () => {
    const v = await formDialog('Doel bewerken', goalFields(g), { wide: true });
    if (!v) return false;
    await patch(`/goals/${g.id}`, { code: v.code.trim(), text: v.text.trim(), example: v.example.trim(), scorable: v.scorable });
  });
}

function deleteGoal(g) {
  act(async () => {
    const n = countDescendants(g);
    const msg = `“${goalLabel(g).slice(0, 80)}” verwijderen${n ? ` samen met ${n} onderliggende doel${n === 1 ? '' : 'en'}` : ''}? `
      + 'Scores blijven bewaard en alles is terug te zetten via Prullenbak.';
    if (!(await confirmDialog(msg, { ok: 'Verwijderen', danger: true }))) return false;
    await del(`/goals/${g.id}`);
  });
}

/** Parse pasted goal rows: Niveau | Code | Omschrijving | Voorbeeld | Scorebaar (header optional). */
export function parseGoalRows(text) {
  const rows = parseTable(text);
  if (!rows.length) return [];
  const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '');
  const head = rows[0].map(norm);
  const known = { niveau: 'level', level: 'level', code: 'code', omschrijving: 'text', doel: 'text', tekst: 'text', text: 'text', voorbeeld: 'example', scorebaar: 'scorable' };
  let cols, data = rows;
  if (head.some((c) => known[c] === 'text')) {
    cols = head.map((c) => known[c] ?? null);
    data = rows.slice(1);
  } else {
    const hasLevel = rows.every((r) => /^[1-4]$/.test(r[0] ?? ''));
    const rest = ['code', 'text', 'example', 'scorable'];
    const width = Math.max(...rows.map((r) => r.length));
    cols = hasLevel ? ['level', ...(width - 1 === 1 ? ['text'] : rest)] : (width === 1 ? ['text'] : rest);
  }
  let prev = 0;
  return data.map((r, i) => {
    const get = (k) => { const j = cols.indexOf(k); return j >= 0 ? (r[j] ?? '').trim() : ''; };
    const lvlTxt = get('level');
    const level = lvlTxt === '' ? 1 : Number(lvlTxt);
    const sc = get('scorable').toLowerCase();
    const item = {
      level, code: get('code').slice(0, 40), text: get('text'), example: get('example'),
      scorable: !/^(nee|n|no|0|false|titel)$/.test(sc),
    };
    let error = null;
    if (!Number.isInteger(level) || level < 1 || level > 4) error = 'Niveau moet 1 tot 4 zijn';
    else if (level > prev + 1) error = `Niveau ${level} volgt op niveau ${prev || '–'}`;
    else if (!item.text) error = 'Omschrijving ontbreekt';
    else if (item.text.length > 1000) error = 'Omschrijving te lang';
    if (!error) prev = level;
    return { ...item, row: i + 1, error };
  });
}

async function importGoals(sid) {
  const area = h('textarea', {
    autofocus: true, 'aria-label': 'Doelen',
    placeholder: 'Kopieer cellen uit Excel en plak ze hier, of kies een CSV-bestand.\nKolommen: Niveau | Code | Omschrijving | Voorbeeld | Scorebaar (ja/nee)\nNiveau 1 = hoofdtitel, 2 = onderdeel, 3–4 = (sub)doel. Een koprij wordt herkend.',
  });
  const file = h('input', { type: 'file', accept: '.csv,.txt,text/csv,text/plain', 'aria-label': 'CSV-bestand' });
  const parentSel = h('select', { 'aria-label': 'Onder titel' },
    h('option', { value: '' }, '(bovenaan, geen titel)'),
    store.goals.filter((g) => !g.scorable).map((g) => h('option', { value: g.id }, '  '.repeat(g.depth) + goalLabel(g).slice(0, 80))));
  const preview = h('div');
  let parsed = [];
  const update = () => {
    parsed = parseGoalRows(area.value);
    const errors = parsed.filter((p) => p.error).length;
    mount(preview, parsed.length
      ? [h('p.hint', `${parsed.length} rij(en)` + (errors ? ` – ${errors} met fouten (rood), los die eerst op.` : ' – klaar om te importeren.')),
        h('div.table-wrap', h('table.grid', h('thead', h('tr', ['#', 'Niv.', 'Code', 'Omschrijving', 'Scorebaar', 'Fout'].map((t) => h('th', t)))),
          h('tbody', parsed.slice(0, 300).map((p) => h('tr', { class: p.error ? 'err' : '' },
            h('td', String(p.row)), h('td', String(p.level)), h('td', p.code),
            h('td.g', { class: p.level > 1 ? `ind${Math.min(p.level - 1, 3)}` : '' }, p.text, p.example && h('div.small.muted', 'Bv. ' + p.example)),
            h('td', p.scorable ? 'ja' : 'titel'), h('td', p.error ?? '')))))) ]
      : h('p.hint', 'Nog niets geplakt.'));
  };
  area.addEventListener('input', update);
  file.addEventListener('change', async () => { if (file.files[0]) { area.value = await file.files[0].text(); update(); } });
  update();
  const ok = await openDialog({
    title: 'Doelen importeren', wide: true,
    body: h('div', area, h('div.row', h('label', h('span', 'Onder titel'), parentSel), h('span.grow'), file), preview),
    actions: [{ label: 'Annuleren', value: false }, {
      label: 'Importeren', primary: true, onClick: async () => {
        if (!parsed.length) { toast('Plak eerst de doelen.', 'error'); return false; }
        if (parsed.some((p) => p.error)) { toast('Los eerst de rode rijen op.', 'error'); return false; }
        try {
          const items = parsed.map(({ level, code, text, example, scorable }) => ({ level, code, text, example, scorable }));
          await post(`/subjects/${sid}/goals/import`, { parent_id: parentSel.value ? Number(parentSel.value) : null, items });
          toast(`${items.length} doel(en) geïmporteerd.`);
          return true;
        } catch (e) { toast(e.message, 'error'); return false; }
      },
    }],
  });
  if (ok) act(async () => {});
}

// ---- EVA's -----------------------------------------------------------------------------------------
async function viewTests(arg) {
  const sid = await pickSubject(arg);
  const intro = "Een EVA is een toets of evaluatie binnen een periode. Volgorde hier = volgorde in het puntenboek.";
  if (!sid) return section("EVA's", intro, emptyState('Maak eerst een vak aan.', h('a.btn.primary', { href: '#/beheer/vakken' }, 'Naar Vakken')));
  const all = store.tests.map((t) => t.id);
  const byPeriod = store.periods.map((p) => [p, store.tests.filter((t) => t.period_id === p.id)]);
  return section("EVA's", intro,
    h('div.body.toolbar', subjectPicker(sid, (id) => go('beheer', 'evas', id)), h('span.grow'),
      h('button.primary', { on: { click: () => editTest(null) } }, '+ Nieuwe EVA')),
    store.tests.length
      ? byPeriod.filter(([, list]) => list.length).map(([p, list]) => [
        h('div.body', h('h3', p.name)),
        h('ul.list', list.map((t, i) => {
          const mv = (d) => act(() => {
            const next = [...all];
            const a = all.indexOf(t.id), b = all.indexOf(list[i + d].id);
            [next[a], next[b]] = [next[b], next[a]];
            return reorder('tests', next);
          });
          return h('li',
            h('span.grow', t.title), t.test_date && h('span.badge', fmtDate(t.test_date)),
            h('a.btn.ghost.small', { href: `#/invoer/${sid}/${t.id}` }, 'Punten'),
            iconBtn('▲', 'EVA omhoog', () => mv(-1), { disabled: i === 0 }),
            iconBtn('▼', 'EVA omlaag', () => mv(1), { disabled: i === list.length - 1 }),
            iconBtn('✎', 'EVA bewerken', () => editTest(t)),
            iconBtn('🗑', 'EVA verwijderen', () => act(async () => {
              if (!(await confirmDialog(`EVA “${t.title}” verwijderen? De scores blijven bewaard; terugzetten kan via Prullenbak.`, { ok: 'Verwijderen', danger: true }))) return false;
              await del(`/tests/${t.id}`);
            }), { danger: true }));
        })),
      ])
      : emptyState("Nog geen EVA's voor dit vak.", h('button.primary', { on: { click: () => editTest(null) } }, '+ Nieuwe EVA')));
}

function editTest(t) {
  act(async () => {
    if (!store.periods.length) { toast('Maak eerst een periode aan.', 'error'); return false; }
    const v = await formDialog(t ? 'EVA bewerken' : 'Nieuwe EVA', [
      { name: 'title', label: 'Naam', value: t?.title ?? '', required: true, max: 200 },
      { name: 'period_id', label: 'Periode', type: 'select', value: t?.period_id ?? store.periods.at(-1).id, options: store.periods.map((p) => ({ value: p.id, label: p.name })) },
      { name: 'test_date', label: 'Datum (optioneel)', type: 'date', value: t?.test_date ?? '' },
    ], { ok: t ? 'Opslaan' : 'Aanmaken' });
    if (!v) return false;
    const body = { title: v.title.trim(), period_id: Number(v.period_id), test_date: v.test_date || null };
    if (t) await patch(`/tests/${t.id}`, body);
    else await post(`/subjects/${store.subjectId}/tests`, body);
  });
}

// ---- Periodes --------------------------------------------------------------------------------------
async function viewPeriods() {
  const ids = store.periods.map((p) => p.id);
  const add = () => act(async () => {
    const name = await askName('Nieuwe periode', `Periode ${store.periods.length + 1}`, 'Naam', 60);
    if (!name) return false;
    await post('/periods', { name });
  });
  return section('Periodes', "Periodes gelden voor alle vakken. EVA's worden per periode gegroepeerd.",
    h('div.body.toolbar', h('button.primary', { on: { click: add } }, '+ Periode')),
    store.periods.length
      ? h('ul.list', store.periods.map((p, i) => h('li',
        h('span.grow', p.name),
        moveBtns(ids, i, (n) => reorder('periods', n), 'Periode'),
        iconBtn('✎', `${p.name} hernoemen`, () => act(async () => {
          const name = await askName('Periode hernoemen', p.name, 'Naam', 60);
          if (!name) return false;
          await patch(`/periods/${p.id}`, { name });
        })),
        iconBtn('🗑', `${p.name} verwijderen`, () => act(async () => {
          if (!(await confirmDialog(`Periode “${p.name}” verwijderen? Dit kan enkel als er geen EVA's meer in zitten.`, { ok: 'Verwijderen', danger: true }))) return false;
          await del(`/periods/${p.id}`);
        }), { danger: true }))))
      : emptyState('Nog geen periodes.', h('button.primary', { on: { click: add } }, '+ Periode')));
}

// ---- Prullenbak ------------------------------------------------------------------------------------
async function viewTrash() {
  let items = [];
  try { ({ items } = await get('/trash')); } catch (e) { toast(e.message, 'error'); }
  const when = (iso) => new Date(iso).toLocaleString('nl-BE', { dateStyle: 'short', timeStyle: 'short' });
  return section('Prullenbak', 'Verwijderde items blijven bewaard (met hun scores) tot je ze definitief verwijdert.',
    items.length
      ? h('ul.list', items.map((it) => h('li',
        h('span.badge', TYPE_LABEL[it.type] ?? it.type),
        h('span.grow', it.label),
        h('span.small.muted', when(it.deleted_at)),
        h('button', { on: { click: () => act(() => post(`/trash/${it.type}/${it.id}/restore`)) } }, 'Terugzetten'),
        h('button.danger', { on: { click: () => act(async () => {
          if (!(await confirmDialog(`“${it.label}” definitief verwijderen? Alle bijhorende gegevens en scores worden permanent gewist. Dit kan niet ongedaan gemaakt worden.`, { title: 'Definitief verwijderen', ok: 'Definitief verwijderen', danger: true }))) return false;
          await del(`/trash/${it.type}/${it.id}`);
        }) } }, 'Definitief verwijderen'))))
      : emptyState('De prullenbak is leeg.'));
}

const VIEWS = { klassen: viewClasses, vakken: viewSubjects, doelen: viewGoals, evas: viewTests, periodes: viewPeriods, prullenbak: viewTrash };

