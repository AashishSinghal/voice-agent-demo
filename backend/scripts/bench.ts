/**
 * Latency benchmark: replays recorded clips against a running backend and
 * reports P50 and P95 for every hop.
 *
 *   npm run bench -- --label baseline
 *   npm run bench -- --url https://<backend> --label render-starter --turns 10
 *   npm run bench:compare -- bench/baseline.json bench/render-starter.json
 *
 * It speaks the browser's socket protocol, so it covers everything from the
 * upload to the first audio arriving. It does not cover the endpoint wait,
 * recording, decoding or playback: those are in the browser's own timeline.
 *
 * Every turn spends real provider quota (about five requests). Needs ffmpeg.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { io, type Socket } from 'socket.io-client';
import { summarise, type Run, type Sample } from '../src/eval/benchStats.js';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    label: { type: 'string', default: 'run' },
    turns: { type: 'string', default: '5' },
    /** Comma-separated: turn, backchannel, interruption. */
    scenarios: { type: 'string', default: 'turn,backchannel,interruption' },
    /** Before each clip sent, to stay under the server's 8 turns a minute. */
    gap: { type: 'string', default: '8000' },
    out: { type: 'string' },
  },
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, '../../frontend/src/lib/fixtures/audio/real');
/** Real recordings, one per path through the server. */
const CLIPS = {
  turn: 'paris-question.wav',
  backchannel: 'yes-over-agent.wav',
  interruption: 'stop-whats-india.wav',
} as const;
type Scenario = keyof typeof CLIPS;

/** Silence added before each clip, and how much of it the server is told to cut. */
const LEAD_MS = 1000;
const TRIM_MS = 300;
/** Long enough for a sleeping free instance to wake. */
const CONNECT_TIMEOUT_MS = 90_000;
const EVENT_TIMEOUT_MS = 60_000;
const PINGS = 5;

interface Clip {
  audio: Buffer;
  clipMs: number;
}

/** The browser uploads webm/opus, so the benchmark must too. */
function loadClip(file: string, dir: string): Clip {
  const out = path.join(dir, `${path.basename(file, '.wav')}.webm`);
  execFileSync('ffmpeg', [
    '-loglevel', 'error', '-y', '-i', path.join(FIXTURES, file),
    '-af', `adelay=${LEAD_MS}:all=1`, '-c:a', 'libopus', '-b:a', '32k', out,
  ]);
  const wav = fs.statSync(path.join(FIXTURES, file)).size;
  // 16kHz mono 16-bit: 32 bytes a millisecond after the 44-byte header.
  return { audio: fs.readFileSync(out), clipMs: LEAD_MS + Math.round((wav - 44) / 32) };
}

interface Received {
  event: string;
  data: any;
  at: number;
}

/** Keeps every event, so one that arrives early is not missed. */
function inbox(socket: Socket) {
  let queue: Received[] = [];
  let wake: (() => void) | null = null;
  socket.onAny((event: string, data: unknown) => {
    if (event === 'debug:trace') return;
    queue.push({ event, data, at: performance.now() });
    wake?.();
  });

  return {
    clear: () => void (queue = []),
    async next(match: (r: Received) => boolean, what: string): Promise<Received> {
      const deadline = Date.now() + EVENT_TIMEOUT_MS;
      for (;;) {
        const failed = queue.find((r) => r.event === 'error' || r.event === 'limit:reached');
        if (failed) throw new Error(`server said: ${failed.data?.message}`);
        const found = queue.findIndex(match);
        if (found >= 0) return queue.splice(found, 1)[0];
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`timed out waiting for ${what}`);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, left);
          wake = () => (clearTimeout(timer), resolve());
        });
      }
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const named = (event: string) => (r: Received) => r.event === event;
const chunkOf = (turnId?: number) => (r: Received) =>
  r.event === 'response:audio:chunk' && (turnId === undefined || r.data.turnId === turnId);
const doneOf = (turnId: number) => (r: Received) => r.event === 'response:done' && r.data.turnId === turnId;

async function health(url: string): Promise<{ info: Record<string, unknown>; rtt: number | null }> {
  const times: number[] = [];
  let info: Record<string, unknown> = {};
  for (let i = 0; i < PINGS; i++) {
    const started = performance.now();
    const response = await fetch(new URL('/health', url), { signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`/health answered ${response.status}`);
    info = (await response.json()) as Record<string, unknown>;
    times.push(performance.now() - started);
  }
  delete info.timestamp;
  return { info, rtt: Math.round(times.sort((a, b) => a - b)[Math.floor(PINGS / 2)]) };
}

function send(socket: Socket, clip: Clip, extra: Record<string, unknown>) {
  socket.emit('audio:input', {
    audio: clip.audio,
    trimStartMs: TRIM_MS,
    clipMs: clip.clipMs,
    spokenMs: clip.clipMs - LEAD_MS,
    ...extra,
  });
  return performance.now();
}

/** The hops of a finished reply, plus what only the sender can see. */
function hopsOf(done: any, sentAt: number, firstAudioAt: number): Sample {
  const { tts, ...hops } = done.metrics.hops;
  const total = Math.round(firstAudioAt - sentAt);
  return {
    ...hops,
    // What is left once the server's own time is taken out: both directions.
    network: hops.serverFirstAudio === null ? null : Math.max(0, total - hops.serverFirstAudio),
    ttsPerSentence: tts.length ? Math.round(tts.reduce((sum: number, t: any) => sum + t.ms, 0) / tts.length) : null,
    firstAudio: total,
    replyDone: done.metrics.totalMs,
  };
}

async function finishReply(socket: Socket, events: ReturnType<typeof inbox>, turnId: number) {
  socket.emit('playback:complete', { turnId });
  await events.next(named('ready:listening'), 'ready:listening');
}

async function runOnce(scenario: Scenario, socket: Socket, events: ReturnType<typeof inbox>, clips: Record<Scenario, Clip>): Promise<Sample> {
  events.clear();
  const askedAt = send(socket, clips.turn, { duringPlayback: false });
  const first = await events.next(chunkOf(), 'first audio');
  const turnId: number = first.data.turnId;

  if (scenario === 'turn') {
    const done = await events.next(doneOf(turnId), 'response:done');
    await finishReply(socket, events, turnId);
    return hopsOf(done.data, askedAt, first.at);
  }

  // Talk over the reply as soon as it starts.
  socket.emit('barge:detected', { turnId, chunksPlayed: 0 });
  const sentAt = send(socket, clips[scenario], { duringPlayback: true, spokenChunks: 0 });

  if (scenario === 'backchannel') {
    const resumed = await events.next(named('playback:resume'), 'playback:resume (was it classified as a backchannel?)');
    const timeline = await events.next(
      (r) => r.event === 'turn:timeline' && r.data.kind === 'backchannel',
      'turn:timeline'
    );
    await events.next(doneOf(turnId), 'response:done');
    await finishReply(socket, events, turnId);
    return { ...marks(timeline.data), decision: Math.round(resumed.at - sentAt) };
  }

  const stopped = await events.next(named('turn:interrupted'), 'turn:interrupted');
  const timeline = await events.next(
    (r) => r.event === 'turn:timeline' && r.data.kind === 'interruption',
    'turn:timeline'
  );
  const reply = await events.next((r) => chunkOf()(r) && r.data.turnId > turnId, 'the new reply');
  const done = await events.next(doneOf(reply.data.turnId), 'response:done');
  await finishReply(socket, events, reply.data.turnId);
  return { ...hopsOf(done.data, sentAt, reply.at), ...marks(timeline.data), decision: Math.round(stopped.at - sentAt) };
}

function marks(timeline: { marks: { label: string; delta: number }[] }): Sample {
  const delta = (prefix: string) => timeline.marks.find((m) => m.label.startsWith(prefix))?.delta ?? null;
  return { prepare: delta('audio prepared'), stt: delta('transcribed'), classify: delta('classified') };
}

async function main() {
  const url = args.url!;
  const turns = Number(args.turns);
  const gap = Number(args.gap);
  const scenarios = args.scenarios!.split(',').map((s) => s.trim()) as Scenario[];
  const unknown = scenarios.filter((s) => !(s in CLIPS));
  if (unknown.length || !(turns > 0)) throw new Error(`bad --scenarios or --turns: ${unknown.join(', ')}`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-'));
  const clips = Object.fromEntries(
    Object.entries(CLIPS).map(([name, file]) => [name, loadClip(file, dir)])
  ) as Record<Scenario, Clip>;
  fs.rmSync(dir, { recursive: true, force: true });

  const wokeAt = performance.now();
  const { info, rtt } = await health(url);
  console.log(`server ${url} ${JSON.stringify(info)} (first contact ${Math.round(performance.now() - wokeAt)}ms)`);

  const socket = io(url, {
    transports: ['websocket'],
    reconnection: false,
    auth: { token: process.env.ACCESS_TOKEN ?? '' },
  });
  const events = inbox(socket);
  const samples: Run['samples'] = {};
  const failures: string[] = [];

  try {
    const connectingAt = performance.now();
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    const connect = Math.round(performance.now() - connectingAt);

    socket.emit('call:start');
    const greeting = await events.next(chunkOf(), 'the greeting');
    await events.next(doneOf(greeting.data.turnId), 'the greeting to finish');
    await finishReply(socket, events, greeting.data.turnId);
    samples.connection = [{ healthRoundTrip: rtt, connect }];

    for (const scenario of scenarios) {
      samples[scenario] = [];
      for (let i = 1; i <= turns; i++) {
        // Talking over a reply costs two turns: the question and the interruption.
        await sleep(scenario === 'turn' ? gap : gap * 2);
        try {
          const sample = await runOnce(scenario, socket, events, clips);
          samples[scenario].push(sample);
          console.log(`${scenario} ${i}/${turns} ${JSON.stringify(sample)}`);
        } catch (error) {
          const message = `${scenario} ${i}: ${(error as Error).message}`;
          failures.push(message);
          console.error(`FAILED ${message}`);
          // Start the next turn from a clean call.
          socket.emit('call:start');
          await sleep(gap);
        }
      }
    }
    socket.emit('call:end');
  } finally {
    socket.disconnect();
  }

  const run: Run = {
    label: args.label!,
    at: new Date().toISOString(),
    url,
    server: info,
    scenarios: Object.fromEntries(Object.entries(samples).map(([name, list]) => [name, summarise(list)])),
    samples,
    failures,
  };

  const out = args.out ?? path.join(HERE, '../bench', `${run.label}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(run, null, 2) + '\n');

  for (const [name, hops] of Object.entries(run.scenarios)) {
    console.log(`\n${name}`);
    console.table(hops);
  }
  console.log(`saved ${out}${failures.length ? ` with ${failures.length} failure(s)` : ''}`);
  process.exitCode = failures.length ? 1 : 0;
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
