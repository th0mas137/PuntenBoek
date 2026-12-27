import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

mkdirSync(path.dirname(config.dbPath), { recursive: true });
export const dbExisted = existsSync(config.dbPath);
export const db = new DatabaseSync(config.dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

/**
 * Schema migrations, applied in order; PRAGMA user_version = number applied.
 * v1: per-teacher JSON blob (app 2.x).  v2: shared, normalized model with stable ids.
 */
const MIGRATIONS = [
  // v1 – legacy (kept so old databases are recognised)
  `CREATE TABLE IF NOT EXISTS gradebooks (
     email TEXT PRIMARY KEY, data TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
     updated_at TEXT NOT NULL DEFAULT (datetime('now')));`,

  // v2 – shared school data. deleted_at = soft delete (recycle bin).
  `CREATE TABLE classes (
     id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, deleted_at TEXT);
   CREATE TABLE students (
     id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
     name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, deleted_at TEXT);
   CREATE TABLE subjects (
     id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
     name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, deleted_at TEXT);
   CREATE TABLE periods (
     id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, deleted_at TEXT);
   -- Goal tree per subject: headings (scorable = 0) and scorable goals/subgoals at any depth.
   CREATE TABLE goals (
     id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
     parent_id INTEGER REFERENCES goals(id) ON DELETE CASCADE,
     scorable INTEGER NOT NULL DEFAULT 1, code TEXT NOT NULL DEFAULT '', text TEXT NOT NULL,
     example TEXT NOT NULL DEFAULT '',  -- optional concrete example ("ex" in the RAVI goal lists)
     sort INTEGER NOT NULL DEFAULT 0, deleted_at TEXT);
   CREATE TABLE tests (
     id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
     period_id INTEGER NOT NULL REFERENCES periods(id) ON DELETE RESTRICT,
     title TEXT NOT NULL, test_date TEXT, sort INTEGER NOT NULL DEFAULT 0, deleted_at TEXT);
   CREATE TABLE test_goals (
     test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
     goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
     PRIMARY KEY (test_id, goal_id));
   CREATE TABLE scores (
     test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
     goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
     student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
     value REAL NOT NULL CHECK (value >= 0 AND value <= 5),
     updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (test_id, goal_id, student_id));
   CREATE INDEX students_class ON students(class_id);
   CREATE INDEX subjects_class ON subjects(class_id);
   CREATE INDEX goals_subject ON goals(subject_id, parent_id);
   CREATE INDEX tests_subject ON tests(subject_id);
   CREATE INDEX scores_student ON scores(student_id);
   CREATE INDEX scores_goal ON scores(goal_id);`,

  // v3 – optional total of a test ("Toets op 20 punten"), used to convert points to a 0–5 score.
  `ALTER TABLE tests ADD COLUMN max_points INTEGER;`,
];

export function migrate() {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    tx(() => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return { from: current, to: MIGRATIONS.length };
}

/** Run fn inside a transaction (node:sqlite has no helper). Nested calls join the outer one. */
let depth = 0;
export function tx(fn) {
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}

// Apply schema migrations at import time, so modules that prepare statements on load see the schema.
export const schema = migrate();
