// Extracts the embedded dataset from a single-file "Puntenboek doelen" HTML.
//   npm run import-html -- "<original.html>"            → data/seed.json  (class lists, EVA's, goals, scores)
//   npm run import-html -- "<RAVI.html>" --goals        → data/goals.json (only the goal lists; replaces the
//                                                          goals during the v2 migration, scores are re-mapped by code)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [src, flag] = process.argv.slice(2);
if (!src) {
  console.error('Usage: npm run import-html -- <file.html> [--goals]');
  process.exit(1);
}
const m = /<script id="data" type="application\/json">([\s\S]*?)<\/script>/.exec(readFileSync(src, 'utf8'));
if (!m) {
  console.error('No <script id="data"> block found.');
  process.exit(1);
}
const data = JSON.parse(m[1]);
for (const s of data) for (const k of ['name', 'goals']) if (!(k in s)) throw new Error(`Sheet missing "${k}"`);

const goalsOnly = flag === '--goals';
const out = path.join(ROOT, 'data', goalsOnly ? 'goals.json' : 'seed.json');
const payload = goalsOnly
  ? data.map((s) => ({ name: s.name, goals: s.goals.map(({ code = '', text, cat = false, ex = '' }) => ({ code, text, cat, ex })) }))
  : data;
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(payload, null, 1));
console.log(`Wrote ${out}`);
for (const s of data) console.log(`  ${s.name}: ${s.goals.length} goal rows` + (goalsOnly ? '' : `, ${s.students.length} students, ${s.evas.length} tests, ${Object.keys(s.scores || {}).length} scores`));
