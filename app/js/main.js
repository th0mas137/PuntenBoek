/**
 * App shell: header (vak picker, tabs, save status), hash router, view lifecycle.
 * Routes:  #/invoer/<subject>[/<test>]   #/leerling/<subject>[/<student>]   #/overzicht/<subject>
 *          #/rapport/<subject>           #/beheer[/<section>[/<id>]]
 * Each view module exports render(main, { subjectId, arg, sub }) and may return a cleanup function.
 */
import { $, h, mount, toast } from './dom.js';
import { store, reloadBoot, loadSubject, allSubjects, lastSubject, onSaveState, flush, restoreStash } from './store.js';

const VIEWS = {
  invoer: () => import('./views/entry.js'),
  leerling: () => import('./views/student.js'),
  overzicht: () => import('./views/overview.js'),
  rapport: () => import('./views/report.js'),
  beheer: () => import('./views/admin.js'),
};
const SUBJECT_VIEWS = new Set(['invoer', 'leerling', 'overzicht', 'rapport']);
let cleanup = null, renderSeq = 0;

export function parseRoute() {
  const [view = 'invoer', a, b, c] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  return { view: VIEWS[view] ? view : 'invoer', a, b, c };
}

/** Navigate (adds a history entry so the browser back button works). */
export function go(...parts) {
  const hash = '#/' + parts.filter((p) => p != null && p !== '').map(encodeURIComponent).join('/');
  if (location.hash === hash) render(); else location.hash = hash;
}

function fillSubjectPicker() {
  const sel = $('#subject');
  mount(sel, store.classes.filter((c) => c.subjects.length).map((c) =>
    h('optgroup', { label: c.name }, c.subjects.map((s) => h('option', { value: s.id }, `${c.name} · ${s.name}`)))));
  sel.disabled = !allSubjects().length;
  if (store.subjectId) sel.value = String(store.subjectId);
}

export async function render() {
  const seq = ++renderSeq;
  const r = parseRoute();
  const main = $('#main');
  for (const a of document.querySelectorAll('#tabs a')) {
    a.toggleAttribute('aria-current', a.dataset.view === r.view);
    if (a.dataset.view === r.view) a.setAttribute('aria-current', 'page');
    a.href = SUBJECT_VIEWS.has(a.dataset.view) && store.subjectId ? `#/${a.dataset.view}/${store.subjectId}` : `#/${a.dataset.view}`;
  }
  try {
    if (SUBJECT_VIEWS.has(r.view)) {
      const known = (id) => allSubjects().some((s) => s.id === id);
      const sid = [Number(r.a), store.subjectId].find(known) ?? lastSubject();
      if (!sid || !allSubjects().some((s) => s.id === sid)) {
        if (cleanup) { cleanup(); cleanup = null; }
        mount(main, h('div.card', h('div.empty',
          h('h2', 'Nog geen vakken'),
          h('p', 'Maak eerst een klas, leerlingen en een vak aan.'),
          h('a.btn.primary', { href: '#/beheer/klassen' }, 'Naar Beheer'))));
        return;
      }
      if (String(sid) !== r.a) { history.replaceState(null, '', `#/${r.view}/${sid}${r.b ? '/' + r.b : ''}`); }
      await loadSubject(sid);
      fillSubjectPicker();
      for (const a of document.querySelectorAll('#tabs a')) {
        if (SUBJECT_VIEWS.has(a.dataset.view)) a.href = `#/${a.dataset.view}/${sid}`;
      }
    }
    if (seq !== renderSeq) return; // a newer navigation started meanwhile
    const mod = await VIEWS[r.view]();
    if (seq !== renderSeq) return;
    if (cleanup) { cleanup(); cleanup = null; }
    main.replaceChildren();
    cleanup = (await mod.render(main, { subjectId: store.subjectId, arg: r.b, sub: r.c, section: r.a })) || null;
  } catch (e) {
    console.error(e);
    mount(main, h('div.card', h('div.empty', h('h2', 'Er ging iets mis'), h('p', e.message || String(e)),
      h('button', { on: { click: () => location.reload() } }, 'Opnieuw laden'))));
  }
}

/** Reload structure (after Beheer changes) and re-render the current view. */
export async function refreshAll() {
  await reloadBoot();
  if (store.subjectId && !allSubjects().some((s) => s.id === store.subjectId)) store.subjectId = null;
  if (store.subjectId) await loadSubject(store.subjectId, { force: true });
  fillSubjectPicker();
}

// ---- Start ----------------------------------------------------------------------------------------
(async () => {
  try {
    await reloadBoot();
  } catch (e) {
    mount($('#main'), h('p.pad', e.message));
    return;
  }
  $('#user').textContent = store.user;
  restoreStash();
  fillSubjectPicker();
  $('#subject').addEventListener('change', (e) => {
    const r = parseRoute();
    go(SUBJECT_VIEWS.has(r.view) ? r.view : 'invoer', e.target.value);
  });
  const status = $('#save');
  onSaveState(({ pending, inflight, failed }) => {
    status.className = 'save' + (failed ? ' err' : '');
    status.textContent = failed ? '⚠ Niet opgeslagen – nieuwe poging…' : inflight || pending ? 'Opslaan…' : 'Alles opgeslagen';
  });
  window.addEventListener('hashchange', () => { flush(); render(); });
  document.addEventListener('pb:rerender', render);
  // Shared data: pick up colleagues' changes when coming back to the tab.
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) { hiddenAt = Date.now(); flush(); return; }
    const typing = document.activeElement?.matches('#main input, #main textarea, #main select');
    if (Date.now() - hiddenAt > 60_000 && !document.querySelector('dialog[open]') && !typing) {
      try { await refreshAll(); render(); } catch {}
    }
  });
  if (!location.hash) history.replaceState(null, '', '#/invoer');
  render();
})().catch((e) => toast(e.message, 'error'));
