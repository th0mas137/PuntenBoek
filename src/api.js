/**
 * JSON API (mounted at /api behind SSO + allow-list + CSRF guard, see server.js).
 * Shared school data: every allowed user may read and manage everything; every change is logged.
 * Deletes are soft (deleted_at) and can be restored or purged via /trash.
 */
import express from 'express';
import { db, tx } from './db.js';
import { log } from './log.js';

export const api = express.Router();

// ---- Validation helpers ------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const conflict = (m) => new HttpError(409, m);
const notFound = () => new HttpError(404, 'Niet gevonden (of verwijderd).');

function str(v, name, { max = 300, min = 1, optional = false } = {}) {
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'string') throw bad(`${name}: tekst verwacht`);
  const s = v.trim().replace(/\s+/g, ' ');
  if (s.length < min || s.length > max) throw bad(`${name}: ${min === 0 ? 'max' : `${min} tot`} ${max} tekens`);
  return s;
}
function longText(v, name, max = 2000) {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > max) throw bad(`${name}: max ${max} tekens`);
  return v.trim();
}
function int(v, name, { optional = false, nullable = false } = {}) {
  if (v === undefined && optional) return undefined;
  if (v === null && nullable) return null;
  if (!Number.isSafeInteger(v) || v < 1) throw bad(`${name}: ongeldig id`);
  return v;
}
function bool(v, name, { optional = false } = {}) {
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'boolean') throw bad(`${name}: true/false verwacht`);
  return v ? 1 : 0;
}
function date(v, name) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw bad(`${name}: datum JJJJ-MM-DD`);
  return v;
}
function list(v, name, max) {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) throw bad(`${name}: lijst van 1 tot ${max} items`);
  return v;
}
/** Total points of a test: whole number 1–200, or null (= no points entry). */
function maxPoints(v) {
  if (v === null) return null;
  if (!Number.isInteger(v) || v < 1 || v > 200) throw bad('Toets op: geheel getal van 1 tot 200');
  return v;
}
const param = (req) => int(Number(req.params.id), 'id');

/** Wrap a handler: runs in a transaction, maps HttpError to JSON, logs the change. */
const handle = (action, fn) => (req, res, next) => {
  try {
    const out = tx(() => fn(req, res)) ?? { ok: true };
    if (action) log.info('change', { user: req.user.email, action, id: req.params.id, ...out.audit });
    delete out.audit;
    res.json(out);
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
    next(e);
  }
};

// ---- Lookups (only live, i.e. not soft-deleted, rows) -------------------------------------
const one = (sql) => { const st = db.prepare(sql); return (id) => st.get(id) ?? (() => { throw notFound(); })(); };
const liveClass = one('SELECT * FROM classes WHERE id = ? AND deleted_at IS NULL');
const liveStudent = one(`SELECT s.* FROM students s JOIN classes c ON c.id = s.class_id
                         WHERE s.id = ? AND s.deleted_at IS NULL AND c.deleted_at IS NULL`);
const liveSubject = one(`SELECT s.* FROM subjects s JOIN classes c ON c.id = s.class_id
                         WHERE s.id = ? AND s.deleted_at IS NULL AND c.deleted_at IS NULL`);
const livePeriod = one('SELECT * FROM periods WHERE id = ? AND deleted_at IS NULL');
const liveGoal = one(`SELECT g.* FROM goals g JOIN subjects s ON s.id = g.subject_id JOIN classes c ON c.id = s.class_id
                      WHERE g.id = ? AND g.deleted_at IS NULL AND s.deleted_at IS NULL AND c.deleted_at IS NULL`);
const liveTest = one(`SELECT t.* FROM tests t JOIN subjects s ON s.id = t.subject_id JOIN classes c ON c.id = s.class_id
                      WHERE t.id = ? AND t.deleted_at IS NULL AND s.deleted_at IS NULL AND c.deleted_at IS NULL`);
const nextSort = (table, where, ...args) =>
  db.prepare(`SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM ${table} WHERE ${where}`).get(...args).n;
const now = () => new Date().toISOString();

// ---- Read ----------------------------------------------------------------------------------
api.get('/bootstrap', (req, res) => {
  const classes = db.prepare('SELECT id, name FROM classes WHERE deleted_at IS NULL ORDER BY sort, id').all();
  const students = db.prepare('SELECT id, class_id, name FROM students WHERE deleted_at IS NULL ORDER BY sort, id').all();
  const subjects = db.prepare('SELECT id, class_id, name FROM subjects WHERE deleted_at IS NULL ORDER BY sort, id').all();
  res.json({
    user: req.user.email,
    periods: db.prepare('SELECT id, name FROM periods WHERE deleted_at IS NULL ORDER BY sort, id').all(),
    classes: classes.map((c) => ({
      ...c,
      students: students.filter((s) => s.class_id === c.id).map(({ id, name }) => ({ id, name })),
      subjects: subjects.filter((s) => s.class_id === c.id).map(({ id, name }) => ({ id, name })),
    })),
  });
});

api.get('/subjects/:id', (req, res, next) => {
  try {
    const s = liveSubject(param(req));
    const goals = db.prepare(`SELECT id, parent_id, scorable, code, text, example FROM goals
                              WHERE subject_id = ? AND deleted_at IS NULL ORDER BY sort, id`).all(s.id);
    const tests = db.prepare(`SELECT t.id, t.period_id, t.title, t.test_date, t.max_points FROM tests t JOIN periods p ON p.id = t.period_id
                              WHERE t.subject_id = ? AND t.deleted_at IS NULL ORDER BY p.sort, t.sort, t.id`).all(s.id);
    const testGoals = db.prepare(`SELECT tg.test_id, tg.goal_id FROM test_goals tg JOIN tests t ON t.id = tg.test_id
                                  JOIN goals g ON g.id = tg.goal_id
                                  WHERE t.subject_id = ? AND t.deleted_at IS NULL AND g.deleted_at IS NULL`).all(s.id);
    const scores = db.prepare(`SELECT x.test_id, x.goal_id, x.student_id, x.value FROM scores x
                               JOIN tests t ON t.id = x.test_id JOIN goals g ON g.id = x.goal_id
                               JOIN students st ON st.id = x.student_id
                               WHERE t.subject_id = ? AND t.deleted_at IS NULL AND g.deleted_at IS NULL
                                 AND st.deleted_at IS NULL`).all(s.id);
    res.json({
      subject: { id: s.id, name: s.name, class_id: s.class_id },
      goals: goals.map((g) => ({ ...g, scorable: !!g.scorable })),
      tests,
      testGoals: testGoals.map((r) => [r.test_id, r.goal_id]),
      scores: scores.map((r) => [r.test_id, r.goal_id, r.student_id, r.value]),
    });
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

// ---- Classes, students, subjects, periods --------------------------------------------------
api.post('/classes', handle('class.create', (req) => {
  const name = str(req.body.name, 'Naam', { max: 100 });
  const id = Number(db.prepare('INSERT INTO classes (name, sort) VALUES (?, ?)').run(name, nextSort('classes', '1')).lastInsertRowid);
  return { id, audit: { name } };
}));
api.patch('/classes/:id', handle('class.update', (req) => {
  const c = liveClass(param(req));
  db.prepare('UPDATE classes SET name = ? WHERE id = ?').run(str(req.body.name, 'Naam', { max: 100 }), c.id);
}));

api.post('/classes/:id/students', handle('student.create', (req) => {
  const c = liveClass(param(req));
  const names = list(req.body.names, 'Leerlingen', 200).map((n) => str(n, 'Naam', { max: 100 }));
  let sort = nextSort('students', 'class_id = ?', c.id);
  const ins = db.prepare('INSERT INTO students (class_id, name, sort) VALUES (?, ?, ?)');
  const ids = names.map((n) => Number(ins.run(c.id, n, sort++).lastInsertRowid));
  return { ids, audit: { count: ids.length } };
}));
api.patch('/students/:id', handle('student.update', (req) => {
  const s = liveStudent(param(req));
  db.prepare('UPDATE students SET name = ? WHERE id = ?').run(str(req.body.name, 'Naam', { max: 100 }), s.id);
}));

api.post('/classes/:id/subjects', handle('subject.create', (req) => {
  const c = liveClass(param(req));
  const name = str(req.body.name, 'Naam', { max: 100 });
  const id = Number(db.prepare('INSERT INTO subjects (class_id, name, sort) VALUES (?, ?, ?)')
    .run(c.id, name, nextSort('subjects', 'class_id = ?', c.id)).lastInsertRowid);
  return { id, audit: { name } };
}));
api.patch('/subjects/:id', handle('subject.update', (req) => {
  const s = liveSubject(param(req));
  db.prepare('UPDATE subjects SET name = ? WHERE id = ?').run(str(req.body.name, 'Naam', { max: 100 }), s.id);
}));

api.post('/periods', handle('period.create', (req) => {
  const name = str(req.body.name, 'Naam', { max: 60 });
  const id = Number(db.prepare('INSERT INTO periods (name, sort) VALUES (?, ?)').run(name, nextSort('periods', '1')).lastInsertRowid);
  return { id, audit: { name } };
}));
api.patch('/periods/:id', handle('period.update', (req) => {
  const p = livePeriod(param(req));
  db.prepare('UPDATE periods SET name = ? WHERE id = ?').run(str(req.body.name, 'Naam', { max: 60 }), p.id);
}));

// ---- Goals ----------------------------------------------------------------------------------
function checkParent(subjectId, parentId, selfId = null) {
  if (parentId == null) return null;
  const p = liveGoal(parentId);
  if (p.subject_id !== subjectId) throw bad('Bovenliggend doel hoort bij een ander vak');
  for (let cur = p; cur; cur = cur.parent_id ? liveGoal(cur.parent_id) : null) {
    if (cur.id === selfId) throw bad('Een doel kan niet onder zichzelf staan');
  }
  return p.id;
}
const goalHasScores = (id) => !!db.prepare('SELECT 1 FROM scores WHERE goal_id = ? LIMIT 1').get(id);

api.post('/subjects/:id/goals', handle('goal.create', (req) => {
  const s = liveSubject(param(req));
  const b = req.body;
  const parent = checkParent(s.id, int(b.parent_id, 'Bovenliggend doel', { optional: true, nullable: true }) ?? null);
  const id = Number(db.prepare(`INSERT INTO goals (subject_id, parent_id, scorable, code, text, example, sort)
                                VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    s.id, parent, bool(b.scorable, 'Scorebaar'), str(b.code ?? '', 'Code', { max: 40, min: 0 }),
    longText(b.text, 'Omschrijving', 1000) || (() => { throw bad('Omschrijving is verplicht'); })(),
    longText(b.example ?? '', 'Voorbeeld') ?? '',
    nextSort('goals', 'subject_id = ? AND parent_id IS ?', s.id, parent)).lastInsertRowid);
  return { id };
}));

/** Bulk import: items with level 1..4 (relative to parent_id), appended in order. */
api.post('/subjects/:id/goals/import', handle('goal.import', (req) => {
  const s = liveSubject(param(req));
  const root = checkParent(s.id, int(req.body.parent_id, 'Bovenliggend doel', { optional: true, nullable: true }) ?? null);
  const items = list(req.body.items, 'Doelen', 1000);
  const ins = db.prepare(`INSERT INTO goals (subject_id, parent_id, scorable, code, text, example, sort) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const stack = [root]; // stack[level-1] = parent id for that level
  let prevLevel = 1;
  items.forEach((it, i) => {
    const level = it.level ?? 1;
    if (!Number.isInteger(level) || level < 1 || level > 4) throw bad(`Rij ${i + 1}: niveau 1 tot 4`);
    if (level > prevLevel + 1) throw bad(`Rij ${i + 1}: niveau ${level} volgt op niveau ${prevLevel}`);
    const text = longText(it.text, `Rij ${i + 1}: omschrijving`, 1000);
    if (!text) throw bad(`Rij ${i + 1}: omschrijving is verplicht`);
    const parent = stack[level - 1] ?? root;
    const id = Number(ins.run(s.id, parent, bool(it.scorable ?? true, `Rij ${i + 1}: scorebaar`),
      str(it.code ?? '', `Rij ${i + 1}: code`, { max: 40, min: 0 }), text, longText(it.example ?? '', 'Voorbeeld') ?? '',
      nextSort('goals', 'subject_id = ? AND parent_id IS ?', s.id, parent)).lastInsertRowid);
    stack[level] = id;
    stack.length = level + 1;
    prevLevel = level;
  });
  return { count: items.length, audit: { count: items.length } };
}));

api.patch('/goals/:id', handle('goal.update', (req) => {
  const g = liveGoal(param(req));
  const b = req.body;
  const fields = {
    code: b.code === undefined ? undefined : str(b.code, 'Code', { max: 40, min: 0 }),
    text: b.text === undefined ? undefined : (longText(b.text, 'Omschrijving', 1000) || (() => { throw bad('Omschrijving is verplicht'); })()),
    example: longText(b.example, 'Voorbeeld'),
    scorable: bool(b.scorable, 'Scorebaar', { optional: true }),
  };
  if (fields.scorable === 0 && goalHasScores(g.id)) throw conflict('Dit doel heeft scores; het kan geen titel worden.');
  if (fields.scorable === 0) db.prepare('DELETE FROM test_goals WHERE goal_id = ?').run(g.id);
  if (b.parent_id !== undefined) {
    const parent = checkParent(g.subject_id, int(b.parent_id, 'Bovenliggend doel', { nullable: true }), g.id);
    if (parent !== g.parent_id) {
      db.prepare('UPDATE goals SET parent_id = ?, sort = ? WHERE id = ?')
        .run(parent, nextSort('goals', 'subject_id = ? AND parent_id IS ?', g.subject_id, parent), g.id);
    }
  }
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) db.prepare(`UPDATE goals SET ${k} = ? WHERE id = ?`).run(v, g.id);
}));

// ---- Tests (EVA's) ----------------------------------------------------------------------------
api.post('/subjects/:id/tests', handle('test.create', (req) => {
  const s = liveSubject(param(req));
  const p = livePeriod(int(req.body.period_id, 'Periode'));
  const title = str(req.body.title, 'Naam', { max: 200 });
  const id = Number(db.prepare('INSERT INTO tests (subject_id, period_id, title, test_date, sort) VALUES (?, ?, ?, ?, ?)')
    .run(s.id, p.id, title, date(req.body.test_date, 'Datum') ?? null, nextSort('tests', 'subject_id = ?', s.id)).lastInsertRowid);
  return { id, audit: { title } };
}));
api.patch('/tests/:id', handle('test.update', (req) => {
  const t = liveTest(param(req));
  const b = req.body;
  if (b.title !== undefined) db.prepare('UPDATE tests SET title = ? WHERE id = ?').run(str(b.title, 'Naam', { max: 200 }), t.id);
  if (b.period_id !== undefined) db.prepare('UPDATE tests SET period_id = ? WHERE id = ?').run(livePeriod(int(b.period_id, 'Periode')).id, t.id);
  if (b.test_date !== undefined) db.prepare('UPDATE tests SET test_date = ? WHERE id = ?').run(date(b.test_date, 'Datum'), t.id);
  if (b.max_points !== undefined) db.prepare('UPDATE tests SET max_points = ? WHERE id = ?').run(maxPoints(b.max_points), t.id);
}));
api.put('/tests/:id/goals', handle('test.goals', (req) => {
  const t = liveTest(param(req));
  if (!Array.isArray(req.body.goal_ids) || req.body.goal_ids.length > 1000) throw bad('goal_ids: lijst verwacht');
  const want = new Set(req.body.goal_ids.map((g) => int(g, 'Doel')));
  for (const gid of want) {
    const g = liveGoal(gid);
    if (g.subject_id !== t.subject_id || !g.scorable) throw bad('Alleen scorebare doelen van dit vak');
  }
  // Only scores the teacher can see (live goals + live pupils) block unlinking.
  const scored = new Set(db.prepare(`SELECT DISTINCT sc.goal_id FROM scores sc
      JOIN goals g ON g.id = sc.goal_id AND g.deleted_at IS NULL
      JOIN students st ON st.id = sc.student_id AND st.deleted_at IS NULL
      WHERE sc.test_id = ?`).all(t.id).map((r) => r.goal_id));
  const missing = [...scored].filter((g) => !want.has(g));
  if (missing.length) throw conflict('Doelen met scores in deze toets kunnen niet worden uitgevinkt. Wis eerst de scores.');
  // Keep links of soft-deleted goals so they come back on restore.
  db.prepare('DELETE FROM test_goals WHERE test_id = ? AND goal_id IN (SELECT id FROM goals WHERE deleted_at IS NULL)').run(t.id);
  const ins = db.prepare('INSERT OR IGNORE INTO test_goals (test_id, goal_id) VALUES (?, ?)');
  for (const g of want) ins.run(t.id, g);
  return { audit: { goals: want.size } };
}));

// ---- Scores -------------------------------------------------------------------------------------
api.put('/scores', handle('scores', (req) => {
  const items = list(req.body.items, 'items', 2000);
  const tests = new Map(), goals = new Map(), students = new Map(), subjects = new Map();
  const cached = (map, fn, id) => { if (!map.has(id)) map.set(id, fn(id)); return map.get(id); };
  const upsert = db.prepare(`INSERT INTO scores (test_id, goal_id, student_id, value, updated_by, updated_at)
                             VALUES (?, ?, ?, ?, ?, datetime('now'))
                             ON CONFLICT (test_id, goal_id, student_id)
                             DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`);
  const del = db.prepare('DELETE FROM scores WHERE test_id = ? AND goal_id = ? AND student_id = ?');
  const link = db.prepare('INSERT OR IGNORE INTO test_goals (test_id, goal_id) VALUES (?, ?)');
  let set = 0, cleared = 0, skipped = 0;
  const live = (map, fn, id) => { try { return cached(map, fn, id); } catch (e) { if (e.status === 404) return null; throw e; } };
  for (const it of items) {
    // Items whose EVA/doel/leerling was deleted meanwhile (by a colleague) are skipped, not fatal.
    const t = live(tests, liveTest, int(it.test_id, 'test_id'));
    const g = live(goals, liveGoal, int(it.goal_id, 'goal_id'));
    const st = live(students, liveStudent, int(it.student_id, 'student_id'));
    const s = t && live(subjects, liveSubject, t.subject_id);
    if (!t || !g || !st || !s) { skipped++; continue; }
    if (g.subject_id !== t.subject_id || st.class_id !== s.class_id) throw bad('Score hoort niet bij dit vak/deze klas');
    if (!g.scorable) throw bad('Dit doel is een titel en kan geen score krijgen');
    if (it.value === null) { del.run(t.id, g.id, st.id); cleared++; continue; }
    if (typeof it.value !== 'number' || !Number.isFinite(it.value) || it.value < 0 || it.value > 5) throw bad('Score moet tussen 0 en 5 liggen');
    upsert.run(t.id, g.id, st.id, Math.round(it.value * 100) / 100, req.user.email);
    link.run(t.id, g.id);
    set++;
  }
  return { set, cleared, skipped, audit: { set, cleared, skipped } };
}));

// ---- Reorder ------------------------------------------------------------------------------------
const CONTAINER = { classes: null, periods: null, students: 'class_id', subjects: 'class_id', tests: 'subject_id', goals: 'parent_id' };
api.post('/reorder', handle('reorder', (req) => {
  const type = req.body.type;
  if (!Object.hasOwn(CONTAINER, type)) throw bad('Onbekend type');
  const ids = list(req.body.ids, 'ids', 1000).map((i) => int(i, 'id'));
  if (new Set(ids).size !== ids.length) throw bad('Dubbele ids');
  const rows = ids.map((i) => db.prepare(`SELECT * FROM ${type} WHERE id = ? AND deleted_at IS NULL`).get(i) ?? (() => { throw notFound(); })());
  const key = CONTAINER[type];
  if (key && new Set(rows.map((r) => r[key])).size > 1) throw bad('Items horen niet bij dezelfde lijst');
  if (type === 'goals' && new Set(rows.map((r) => r.subject_id)).size > 1) throw bad('Items horen niet bij hetzelfde vak');
  const up = db.prepare(`UPDATE ${type} SET sort = ? WHERE id = ?`);
  ids.forEach((id, i) => up.run(i, id));
  return { audit: { type, count: ids.length } };
}));

// ---- Delete (soft) / trash ----------------------------------------------------------------------
const TYPES = {
  classes: { label: 'x.name', from: 'classes x', live: liveClass },
  students: { label: "c.name || ' · ' || x.name", from: 'students x JOIN classes c ON c.id = x.class_id', live: liveStudent },
  subjects: { label: "c.name || ' · ' || x.name", from: 'subjects x JOIN classes c ON c.id = x.class_id', live: liveSubject },
  periods: { label: 'x.name', from: 'periods x', live: livePeriod },
  goals: { label: "c.name || ' · ' || s.name || ' · ' || TRIM(x.code || ' ' || x.text)", from: 'goals x JOIN subjects s ON s.id = x.subject_id JOIN classes c ON c.id = s.class_id', live: liveGoal },
  tests: { label: "c.name || ' · ' || s.name || ' · ' || x.title", from: 'tests x JOIN subjects s ON s.id = x.subject_id JOIN classes c ON c.id = s.class_id', live: liveTest },
};
const typeParam = (req) => { if (!Object.hasOwn(TYPES, req.params.type)) throw notFound(); return req.params.type; };

/** Goal ids of a subtree (including root), optionally only rows with a given deleted_at. */
function subtree(rootId, deletedAt) {
  return db.prepare(`WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT g.id FROM goals g JOIN t ON g.parent_id = t.id
                     WHERE g.deleted_at IS ?) SELECT id FROM t`).all(rootId, deletedAt).map((r) => r.id);
}

api.delete('/:type/:id', handle('delete', (req) => {
  const type = typeParam(req);
  const row = TYPES[type].live(param(req));
  if (type === 'periods' && db.prepare('SELECT 1 FROM tests WHERE period_id = ? AND deleted_at IS NULL LIMIT 1').get(row.id))
    throw conflict('Deze periode bevat nog toetsen. Verplaats of verwijder die eerst.');
  const ts = now();
  if (type === 'goals') {
    const ids = subtree(row.id, null);
    const up = db.prepare('UPDATE goals SET deleted_at = ? WHERE id = ?');
    ids.forEach((id) => up.run(ts, id));
    return { audit: { type, count: ids.length } };
  }
  db.prepare(`UPDATE ${type} SET deleted_at = ? WHERE id = ?`).run(ts, row.id);
  return { audit: { type } };
}));

api.get('/trash', (req, res) => {
  const items = Object.entries(TYPES).flatMap(([type, t]) =>
    db.prepare(`SELECT x.id, ${t.label} AS label, x.deleted_at FROM ${t.from} WHERE x.deleted_at IS NOT NULL
                ${type === 'goals' ? 'AND (x.parent_id IS NULL OR (SELECT p.deleted_at FROM goals p WHERE p.id = x.parent_id) IS NOT x.deleted_at)' : ''}`)
      .all().map((r) => ({ type, ...r })));
  items.sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
  res.json({ items: items.slice(0, 500) });
});

const PARENT_CHECK = {
  students: 'SELECT c.deleted_at d, c.name n FROM classes c JOIN students x ON x.class_id = c.id WHERE x.id = ?',
  subjects: 'SELECT c.deleted_at d, c.name n FROM classes c JOIN subjects x ON x.class_id = c.id WHERE x.id = ?',
  tests: `SELECT COALESCE(s.deleted_at, p.deleted_at) d, s.name || ' / ' || p.name n FROM tests x
          JOIN subjects s ON s.id = x.subject_id JOIN periods p ON p.id = x.period_id WHERE x.id = ?`,
  goals: `SELECT COALESCE(s.deleted_at, p.deleted_at) d, COALESCE(p.text, s.name) n FROM goals x
          JOIN subjects s ON s.id = x.subject_id LEFT JOIN goals p ON p.id = x.parent_id WHERE x.id = ?`,
};

api.post('/trash/:type/:id/restore', handle('restore', (req) => {
  const type = typeParam(req);
  const id = param(req);
  const row = db.prepare(`SELECT * FROM ${type} WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
  if (!row) throw notFound();
  const parent = PARENT_CHECK[type] && db.prepare(PARENT_CHECK[type]).get(id);
  if (parent?.d) throw conflict(`Herstel eerst "${parent.n}" (staat ook in de prullenbak).`);
  if (type === 'goals') {
    const ids = subtree(id, row.deleted_at);
    const up = db.prepare('UPDATE goals SET deleted_at = NULL WHERE id = ?');
    ids.forEach((g) => up.run(g));
    return { audit: { type, count: ids.length } };
  }
  db.prepare(`UPDATE ${type} SET deleted_at = NULL WHERE id = ?`).run(id);
  return { audit: { type } };
}));

api.delete('/trash/:type/:id', handle('purge', (req) => {
  const type = typeParam(req);
  const id = param(req);
  const row = db.prepare(`SELECT id FROM ${type} WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
  if (!row) throw notFound();
  if (type === 'periods' && db.prepare('SELECT 1 FROM tests WHERE period_id = ? LIMIT 1').get(id))
    throw conflict('Er bestaan nog (verwijderde) toetsen in deze periode. Verwijder die eerst definitief.');
  db.prepare(`DELETE FROM ${type} WHERE id = ?`).run(id); // ON DELETE CASCADE removes children and scores
  return { audit: { type } };
}));

api.use((req, res) => res.status(404).json({ error: 'not found' }));
