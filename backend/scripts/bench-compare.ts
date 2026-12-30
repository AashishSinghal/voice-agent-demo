/** Compare two benchmark runs hop by hop: npm run bench:compare -- before.json after.json */
import fs from 'node:fs';
import { verdict, type Run } from '../src/eval/benchStats.js';

const [beforePath, afterPath] = process.argv.slice(2);
if (!beforePath || !afterPath) {
  console.error('usage: npm run bench:compare -- <before.json> <after.json>');
  process.exit(1);
}
const read = (file: string): Run => JSON.parse(fs.readFileSync(file, 'utf8'));
const before = read(beforePath);
const after = read(afterPath);

console.log(`before: ${before.label} ${before.at} ${before.url} ${JSON.stringify(before.server)}`);
console.log(`after:  ${after.label} ${after.at} ${after.url} ${JSON.stringify(after.server)}`);

for (const [scenario, hops] of Object.entries(after.scenarios)) {
  const rows: Record<string, unknown> = {};
  for (const [hop, now] of Object.entries(hops)) {
    const was = before.scenarios[scenario]?.[hop];
    if (!was) continue;
    rows[hop] = {
      'p50 before': was.p50,
      'p50 after': now.p50,
      change: now.p50 - was.p50,
      'p95 before': was.p95,
      'p95 after': now.p95,
      n: `${was.n}/${now.n}`,
      verdict: verdict(was, now),
    };
  }
  console.log(`\n${scenario}`);
  console.table(rows);
}

for (const run of [before, after]) {
  if (run.failures.length) console.log(`\n${run.label} had ${run.failures.length} failure(s): ${run.failures.join('; ')}`);
}
