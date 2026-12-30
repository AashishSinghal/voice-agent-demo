/**
 * Summarises and compares benchmark runs. No files or sockets, so it is tested
 * in smoke.ts; scripts/bench.ts and scripts/bench-compare.ts do the rest.
 */

/** A change smaller than both of these is treated as noise. */
export const NOISE_MS = 50;
export const NOISE_RATIO = 0.1;
/** With fewer samples than this, no verdict is given. */
export const MIN_SAMPLES = 5;

export interface Stat {
  n: number;
  p50: number;
  p95: number;
}

/** One turn: hop name to milliseconds. */
export type Sample = Record<string, number | null | undefined>;

export interface Run {
  label: string;
  at: string;
  url: string;
  /** What the server said it was running, from /health. */
  server: Record<string, unknown>;
  /** Scenario name to hop name to stat. */
  scenarios: Record<string, Record<string, Stat>>;
  samples: Record<string, Sample[]>;
  failures: string[];
}

/** Nearest-rank, as in the browser's lib/percentile.ts. */
function rank(sorted: number[], p: number): number {
  return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]);
}

export function summarise(samples: Sample[]): Record<string, Stat> {
  const byHop = new Map<string, number[]>();
  for (const sample of samples) {
    for (const [hop, ms] of Object.entries(sample)) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) continue;
      byHop.set(hop, [...(byHop.get(hop) ?? []), ms]);
    }
  }
  return Object.fromEntries(
    [...byHop].map(([hop, values]) => {
      const sorted = values.sort((a, b) => a - b);
      return [hop, { n: sorted.length, p50: rank(sorted, 0.5), p95: rank(sorted, 0.95) }];
    })
  );
}

export type Verdict = 'faster' | 'slower' | 'same' | 'too few';

/** Judged on the median: with runs this small, P95 is one bad request. */
export function verdict(before: Stat, after: Stat): Verdict {
  if (Math.min(before.n, after.n) < MIN_SAMPLES) return 'too few';
  const delta = after.p50 - before.p50;
  if (Math.abs(delta) <= Math.max(NOISE_MS, before.p50 * NOISE_RATIO)) return 'same';
  return delta < 0 ? 'faster' : 'slower';
}
