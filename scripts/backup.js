// Consistent online backup (safe while the app is running) using SQLite's VACUUM INTO.
// Keeps the newest KEEP files. Schedule it, e.g. daily via cron:
//   15 2 * * *  cd /srv/puntenboek && npm run backup >> data/backups/backup.log 2>&1
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import { db } from '../src/db.js';

const KEEP = Number(process.env.BACKUP_KEEP) || 30;

mkdirSync(config.backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const file = path.join(config.backupDir, `puntenboek-${stamp}.db`);

db.prepare('VACUUM INTO ?').run(file);
db.close();
console.log(`${new Date().toISOString()} backup written: ${file}`);

const old = readdirSync(config.backupDir).filter((f) => /^puntenboek-.*\.db$/.test(f)).sort().reverse().slice(KEEP);
for (const f of old) rmSync(path.join(config.backupDir, f));
if (old.length) console.log(`removed ${old.length} old backup(s)`);
