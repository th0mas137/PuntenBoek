/**
 * One-time conversion of the legacy data (seed.json + one per-teacher JSON gradebook, index based)
 * into the shared v2 model with stable ids. Runs at startup only while the v2 tables are empty.
 *
 * Source gradebook: MIGRATE_FROM=<email> if set, else the only legacy gradebook, else the seed scores.
 * Goal lists: data/goals.json (newer goal definitions, e.g. the RAVI version) when present, else seed.json.
 * Legacy scores point at goal *positions* in seed.json; they are re-mapped to the new goals by goal code
 * (ties broken by text similarity, then exact text). Scored goals that cannot be matched are never dropped:
 * they are kept under a heading "Vervangen doelen (met scores)".
 * A backup of the database is written first (data/backups/pre-v2-*.db).
 */
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db, tx, dbExisted } from './db.js';

const CODE_IN_TEXT = /^([A-Z]{2,}\d*_[\d.]*\d)\.?\s+([\s\S]+)$/; // "BV1_03.01.03.01.01. Ik bepaal …"
const NUMERIC_CODE = /^\d+(\.\d+)*$/;
const titleCase = (s) => s.toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
const words = (s) => new Set(s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean));
function similarity(a, b) {
  const A = words(a), B = words(b);
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / (A.size + B.size - n || 1);
}

/** Split a legacy row into { code, text }: the code is either in .code or prefixed in the text. */
export function splitCode(g) {
  let code = (g.code || '').trim(), text = String(g.text).trim();
  const m = !code && CODE_IN_TEXT.exec(text);
  if (m) { code = m[1]; text = m[2].trim(); }
  return { code: code.replace(/\.$/, ''), text };
}

/**
 * Flat legacy rows (cat = heading) → tree nodes { code, text, example, scorable, parent (row index) }.
 *   domain       heading with a numeric code ("1.1 Lezen"), or any plain heading when the sheet has none
 *   subdomain    plain heading in a sheet that has numeric domains ("Vlot en vloeiend lezen")
 *   leerplandoel "De leerlingen …" (heading or scorable, as in the source)
 *   goal         everything else; "Ik …" rows are always scorable subgoals
 */
export function buildTree(rows) {
  const parsed = rows.map((g) => ({ ...splitCode(g), cat: !!g.cat, example: String(g.ex || '').trim() }));
  const numericDomains = parsed.some((r) => r.cat && NUMERIC_CODE.test(r.code));
  let domain = null, sub = null, lpd = null;
  return parsed.map((r, i) => {
    const isLpd = /^De leerlingen\b/i.test(r.text), isIk = /^Ik\b/.test(r.text);
    let parent, scorable;
    if (r.cat && !isLpd && !isIk) {
      scorable = 0;
      if (!numericDomains || NUMERIC_CODE.test(r.code)) { parent = null; domain = i; sub = null; }
      else { parent = domain; sub = i; }
      lpd = null;
    } else if (isLpd) {
      parent = sub ?? domain;
      scorable = r.cat ? 0 : 1;
      // A code-prefixed leerplandoel (BV1_xx) groups the "Ik …" subgoals that follow it.
      lpd = r.cat || /^[A-Z]{2,}\d*_/.test(r.code) ? i : null;
    } else {
      parent = lpd ?? sub ?? domain;
      scorable = 1;
    }
    return { code: r.code, text: r.text, example: r.example, scorable, parent };
  });
}

/**
 * Map each legacy goal row index → new tree node index (or -1).
 * Order: scorable node with the same code (best text match on duplicates) → heading with the same code
 * (the caller makes it scorable when it has scores, e.g. a leerplandoel scored before) → equal text.
 */
export function mapGoals(oldRows, newNodes) {
  const all = newNodes.map((n, j) => ({ n, j }));
  const scorable = all.filter((x) => x.n.scorable);
  return oldRows.map((g) => {
    if (g.cat) return -1;
    const o = splitCode(g);
    let cands = o.code ? scorable.filter((x) => x.n.code === o.code) : [];
    if (!cands.length && o.code) cands = all.filter((x) => x.n.code === o.code);
    if (cands.length > 1) cands = [cands.reduce((a, b) => (similarity(o.text, b.n.text) > similarity(o.text, a.n.text) ? b : a))];
    if (!cands.length) cands = scorable.filter((x) => x.n.text.toLowerCase() === o.text.toLowerCase()).slice(0, 1);
    return cands.length ? cands[0].j : -1;
  });
}

export function migrateLegacy(log) {
  if (db.prepare('SELECT COUNT(*) AS n FROM classes').get().n > 0) return;
  if (!existsSync(config.seedPath)) {
    log.info('fresh install: no seed.json, starting with an empty database');
    return;
  }
  const seed = JSON.parse(readFileSync(config.seedPath, 'utf8'));
  const rows = db.prepare('SELECT email, data FROM gradebooks ORDER BY updated_at DESC').all();
  const want = process.env.MIGRATE_FROM?.trim().toLowerCase();
  let source = null;
  if (want) {
    source = rows.find((r) => r.email === want);
    if (!source) throw new Error(`MIGRATE_FROM=${want}: no legacy gradebook for that email`);
  } else if (rows.length === 1) {
    source = rows[0];
  } else if (rows.length > 1) {
    throw new Error(`Several legacy gradebooks (${rows.map((r) => r.email).join(', ')}): set MIGRATE_FROM=<email> in .env`);
  }
  const state = source ? JSON.parse(source.data) : seed.map((s) => ({ ...(s.scores || {}) }));
  if (!Array.isArray(state) || state.length !== seed.length) throw new Error('Legacy gradebook does not match seed.json');
  const goalDefs = new Map(existsSync(config.goalsPath)
    ? JSON.parse(readFileSync(config.goalsPath, 'utf8')).map((s) => [s.name, s.goals]) : []);

  if (dbExisted) {
    mkdirSync(config.backupDir, { recursive: true });
    const file = path.join(config.backupDir, `pre-v2-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    db.prepare('VACUUM INTO ?').run(file);
    log.info('backup before migration', { file });
  }

  const stats = tx(() => convert(seed, state, goalDefs, source?.email ?? 'migratie'));
  log.info('legacy data migrated', {
    source: source?.email ?? 'seed.json', goalSource: goalDefs.size ? 'goals.json' : 'seed.json', ...stats,
  });
  if (stats.unmatched.length) log.warn('scored goals not found in new goal lists – kept under "Vervangen doelen"', { goals: stats.unmatched });
}

function convert(seed, state, goalDefs, by) {
  const ins = {
    cls: db.prepare('INSERT INTO classes (name, sort) VALUES (?, ?)'),
    stu: db.prepare('INSERT INTO students (class_id, name, sort) VALUES (?, ?, ?)'),
    sub: db.prepare('INSERT INTO subjects (class_id, name, sort) VALUES (?, ?, ?)'),
    per: db.prepare('INSERT INTO periods (name, sort) VALUES (?, ?)'),
    goal: db.prepare('INSERT INTO goals (subject_id, parent_id, scorable, code, text, example, sort) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    test: db.prepare('INSERT INTO tests (subject_id, period_id, title, sort) VALUES (?, ?, ?, ?)'),
    tg: db.prepare('INSERT OR IGNORE INTO test_goals (test_id, goal_id) VALUES (?, ?)'),
    score: db.prepare('INSERT OR REPLACE INTO scores (test_id, goal_id, student_id, value, updated_by) VALUES (?, ?, ?, ?, ?)'),
  };
  const id = (r) => Number(r.lastInsertRowid);
  const stats = { classes: 0, students: 0, subjects: 0, goals: 0, tests: 0, scores: 0, unmatched: [], madeScorable: [] };

  // Periods (global): "PERIODE 2" → "Periode 2", in natural order.
  const periodNames = [...new Set(seed.flatMap((s, i) => [...s.evas, ...(state[i].x || [])].map((e) => e.p)))]
    .sort((a, b) => a.localeCompare(b, 'nl', { numeric: true }));
  const periodId = new Map(periodNames.map((p, i) => [p, id(ins.per.run(titleCase(p), i))]));

  // Classes: "FRANS Fase 1" → class "Fase 1", subject "Frans". Sheets of one class share the student list.
  const classes = new Map();
  seed.forEach((sheet, i) => {
    const m = /^(.*?)\s+(fase\s*\d+)$/i.exec(sheet.name.trim());
    let className = m ? titleCase(m[2]) : sheet.name;
    const subjectName = m ? titleCase(m[1]) : sheet.name;
    let cls = classes.get(className);
    if (cls && JSON.stringify(cls.names) !== JSON.stringify(sheet.students)) {
      className = `${className} (${subjectName})`; // different list → separate class
      cls = classes.get(className);
    }
    if (!cls) {
      const cid = id(ins.cls.run(className, classes.size));
      cls = { id: cid, names: sheet.students, students: sheet.students.map((n, s) => id(ins.stu.run(cid, n, s))) };
      classes.set(className, cls);
      stats.classes++;
      stats.students += cls.students.length;
    }
    const subjectId = id(ins.sub.run(cls.id, subjectName, i));
    stats.subjects++;
    const st = state[i];

    // Goal tree (newer definitions from goals.json when available) + legacy index → new goal id.
    const nodes = buildTree(goalDefs.get(sheet.name) ?? sheet.goals);
    const mapped = mapGoals(sheet.goals, nodes);
    const scoredOld = new Set(Object.keys(st).filter((k) => /^\d+,\d+,\d+$/.test(k)).map((k) => +k.split(',')[0]));
    mapped.forEach((j, gi) => {
      if (j >= 0 && !nodes[j].scorable && scoredOld.has(gi)) {
        nodes[j].scorable = 1; // keep scores on a goal that became a heading
        stats.madeScorable.push(`${sheet.name}: ${nodes[j].code}`);
      }
    });
    const nodeId = [];
    nodes.forEach((n, j) => {
      nodeId[j] = id(ins.goal.run(subjectId, n.parent == null ? null : nodeId[n.parent], n.scorable, n.code, n.text, n.example, j));
      stats.goals++;
    });
    let archive = null;
    const goalId = sheet.goals.map((g, gi) => {
      if (mapped[gi] >= 0) return nodeId[mapped[gi]];
      if (!scoredOld.has(gi)) return null; // unscored legacy goal that no longer exists: nothing to keep
      archive ??= id(ins.goal.run(subjectId, null, 0, '', 'Vervangen doelen (met scores)', '', nodes.length));
      const { code, text } = splitCode(g);
      stats.unmatched.push(`${sheet.name}: ${code} ${text.slice(0, 60)}`.trim());
      return id(ins.goal.run(subjectId, archive, 1, code, text, '', gi));
    });

    // Tests: original EVA's + extra tests, with renamed titles.
    const evas = [...sheet.evas, ...(st.x || [])];
    const testId = evas.map((e, j) => {
      stats.tests++;
      return id(ins.test.run(subjectId, periodId.get(e.p), String(st['n' + j] ?? e.t).trim() || `Toets ${j + 1}`, j));
    });

    for (const [k, v] of Object.entries(st)) {
      let mm;
      if ((mm = /^(\d+),(\d+),(\d+)$/.exec(k))) {
        const [g, e, s] = [+mm[1], +mm[2], +mm[3]];
        if (goalId[g] == null || testId[e] == null || cls.students[s] == null || typeof v !== 'number') continue;
        ins.score.run(testId[e], goalId[g], cls.students[s], Math.min(5, Math.max(0, v)), by);
        ins.tg.run(testId[e], goalId[g]);
        stats.scores++;
      } else if ((mm = /^t(\d+),(\d+)$/.exec(k)) && goalId[+mm[1]] != null && testId[+mm[2]] != null) {
        ins.tg.run(testId[+mm[2]], goalId[+mm[1]]);
      }
    }
  });
  return stats;
}
