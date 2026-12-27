/**
 * Client state: bootstrap data (classes, students, subjects, periods) + the loaded subject (goals, tests,
 * scores) with derived lookups. Views read from here and call the mutation helpers; after a structural
 * change call reloadBoot()/reloadSubject() and re-render.
 */
import { get, put } from './api.js';
import { toast } from './dom.js';

const LAST_SUBJECT = 'pb.subject'; // only an id, no pupil data

export const store = {
  user: '',
  periods: [],          // [{ id, name }]
  classes: [],          // [{ id, name, students: [{id,name}], subjects: [{id,name}] }]
  subjectId: null,
  subject: null,        // { id, name, class_id }
  goals: [],            // tree in display order: { id, parent_id, scorable, code, text, example, depth, children: [] }
  goalById: new Map(),
  tests: [],            // [{ id, period_id, title, test_date, max_points }] ordered by period, then sort
  testById: new Map(),
  testGoals: new Map(), // testId → Set(goalId)
  scores: new Map(),    // `${test}|${goal}|${student}` → value
};

// ---- Bootstrap ----------------------------------------------------------------------------------
export async function reloadBoot() {
  const b = await get('/bootstrap');
  store.user = b.user;
  store.periods = b.periods;
  store.classes = b.classes;
  return b;
}

/** All subjects with their class, for the subject picker. */
export const allSubjects = () => store.classes.flatMap((c) => c.subjects.map((s) => ({ ...s, class: c })));
export const classOf = (subjectId) => store.classes.find((c) => c.subjects.some((s) => s.id === subjectId)) ?? null;
export const students = () => classOf(store.subjectId)?.students ?? [];
export const periodName = (id) => store.periods.find((p) => p.id === id)?.name ?? '?';

export function rememberSubject(id) { try { localStorage.setItem(LAST_SUBJECT, String(id)); } catch {} }
export function lastSubject() {
  const id = Number(localStorage.getItem(LAST_SUBJECT));
  return allSubjects().some((s) => s.id === id) ? id : allSubjects()[0]?.id ?? null;
}

// ---- Subject detail -----------------------------------------------------------------------------
let loadSeq = 0;
export async function loadSubject(id, { force = false } = {}) {
  if (!force && store.subjectId === id && store.subject) return;
  const seq = ++loadSeq;
  const d = await get(`/subjects/${id}`);
  if (seq !== loadSeq) return; // a newer load (other vak) started meanwhile: don't overwrite it
  store.subjectId = id;
  store.subject = d.subject;
  rememberSubject(id);

  // Goal tree: keep server order (sort) within each parent, flatten depth-first.
  const byId = new Map(d.goals.map((g) => [g.id, { ...g, children: [] }]));
  const roots = [];
  for (const g of byId.values()) (g.parent_id && byId.has(g.parent_id) ? byId.get(g.parent_id).children : roots).push(g);
  const flat = [];
  const walk = (list, depth) => list.forEach((g) => { g.depth = depth; flat.push(g); walk(g.children, depth + 1); });
  walk(roots, 0);
  store.goals = flat;
  store.goalById = byId;

  store.tests = d.tests;
  store.testById = new Map(d.tests.map((t) => [t.id, t]));
  store.testGoals = new Map(d.tests.map((t) => [t.id, new Set()]));
  for (const [t, g] of d.testGoals) store.testGoals.get(t)?.add(g);
  store.scores = new Map(d.scores.map(([t, g, s, v]) => [`${t}|${g}|${s}`, v]));
  // Unsaved local edits win over the (older) server copy.
  for (const [k, p] of pending) if (p.value == null) store.scores.delete(k); else store.scores.set(k, p.value);
}
export const reloadSubject = () => loadSubject(store.subjectId, { force: true });

/** Path of headings above a goal, e.g. ["1.1 Lezen", "Vlot en vloeiend lezen"]. */
export function ancestors(goal) {
  const out = [];
  for (let p = store.goalById.get(goal.parent_id); p; p = store.goalById.get(p.parent_id)) out.unshift(p);
  return out;
}
export const goalLabel = (g) => (g.code ? `${g.code} ${g.text}` : g.text);
export const scorableGoals = () => store.goals.filter((g) => g.scorable);
export const score = (t, g, s) => store.scores.get(`${t}|${g}|${s}`) ?? null;

/** Goals used in a test: explicitly linked or having scores (same rule as the original app). */
export function testGoalIds(testId) {
  return store.testGoals.get(testId) ?? new Set();
}

// ---- Score saving: batched, debounced, retried ----------------------------------------------------
const pending = new Map(); // key → { test_id, goal_id, student_id, value }
const listeners = new Set();
let timer = null, inflight = false, failed = false;

/** Subscribe to save-state changes: fn({ pending, inflight, failed }). */
export function onSaveState(fn) { listeners.add(fn); fn(saveState()); return () => listeners.delete(fn); }
const saveState = () => ({ pending: pending.size, inflight, failed });
const notify = () => listeners.forEach((fn) => fn(saveState()));
export const hasUnsaved = () => pending.size > 0 || inflight;

/** Update a score locally (immediately) and queue it for the server. value null = clear. */
export function setScore(test_id, goal_id, student_id, value) {
  const key = `${test_id}|${goal_id}|${student_id}`;
  if (value == null) store.scores.delete(key); else store.scores.set(key, value);
  if (value != null) store.testGoals.get(test_id)?.add(goal_id);
  pending.set(key, { test_id, goal_id, student_id, value });
  clearTimeout(timer);
  timer = setTimeout(flush, 400);
  notify();
}
export const isPending = (t, g, s) => pending.has(`${t}|${g}|${s}`);

export async function flush() {
  if (inflight || !pending.size) return;
  inflight = true;
  const batch = [...pending.entries()];
  pending.clear();
  notify();
  try {
    for (let i = 0; i < batch.length; i += 1000) await put('/scores', { items: batch.slice(i, i + 1000).map(([, v]) => v) });
    failed = false;
  } catch (e) {
    // Put them back (unless edited again meanwhile) and retry; validation errors are shown once.
    const permanent = e.status >= 400 && e.status < 500 && e.status !== 401;
    if (permanent) {
      // Rejected by the server: drop this batch, but keep cells edited again meanwhile (they're in pending).
      toast(`Score niet opgeslagen: ${e.message}`, 'error');
      failed = false;
      await reloadSubject().catch(() => {});
      document.dispatchEvent(new CustomEvent('pb:rerender'));
    } else {
      for (const [k, v] of batch) if (!pending.has(k)) pending.set(k, v);
      failed = true;
      setTimeout(flush, 5000);
    }
  } finally {
    inflight = false;
    notify();
    if (pending.size && !failed) flush();
  }
}

// Unsaved scores survive a reload / session-expiry redirect (ids + values only, this tab only).
const STASH = 'pb.pending';
window.addEventListener('beforeunload', (e) => {
  if (!hasUnsaved()) return;
  try { sessionStorage.setItem(STASH, JSON.stringify([...pending.values()])); } catch {}
  flush();
  if (!window.pbRedirecting) e.preventDefault();
});
/** After boot: re-queue scores stashed before an unload. */
export function restoreStash() {
  let items = [];
  try { items = JSON.parse(sessionStorage.getItem(STASH) || '[]'); sessionStorage.removeItem(STASH); } catch {}
  for (const p of items) pending.set(`${p.test_id}|${p.goal_id}|${p.student_id}`, p);
  if (items.length) { notify(); flush(); }
}
