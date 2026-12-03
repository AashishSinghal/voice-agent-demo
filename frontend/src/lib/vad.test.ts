import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnergyCore } from './vad/energy.ts';
import { createSileroCore } from './vad/silero.ts';
import { resolveVadKind } from './vad/index.ts';
import type { VadCore, VadEvent, VadTuning } from './vad/types.ts';

const TUNING: VadTuning = { speechDuration: 250, silenceDuration: 900, speechFactor: 3, silenceFactor: 1.8 };
const FRAME_MS = 32;

/** Feed `score` for `ms` of clock and collect the edges, with the clock carried between calls. */
function player(core: VadCore) {
  let now = 1_000_000;
  const events: { at: number; event: VadEvent }[] = [];
  return {
    events,
    play(score: number, ms: number) {
      for (let t = 0; t < ms; t += FRAME_MS) {
        now += FRAME_MS;
        for (const event of core.push(score, now, TUNING)) events.push({ at: now, event });
      }
    },
  };
}

test('silero core starts after sustained probability and ends after silence', () => {
  const p = player(createSileroCore());
  p.play(0.02, 500);
  p.play(0.9, 400);
  assert.deepEqual(p.events.map((e) => e.event), ['start']);
  p.play(0.02, 1200);
  assert.deepEqual(p.events.map((e) => e.event), ['start', 'end']);
});

test('silero core ignores a blip shorter than the onset window', () => {
  const p = player(createSileroCore());
  p.play(0.02, 500);
  p.play(0.9, 96);
  p.play(0.02, 1500);
  assert.ok(!p.events.some((e) => e.event === 'start'));
});

test('silero core bridges a short dip inside a word', () => {
  const p = player(createSileroCore());
  p.play(0.02, 500);
  p.play(0.9, 128);
  p.play(0.2, 64); // under the 120ms onset gap
  p.play(0.9, 200);
  assert.deepEqual(p.events.map((e) => e.event), ['start']);
});

test('silero thresholds are fixed and the meter scale is a probability', () => {
  const core = createSileroCore();
  assert.equal(core.calibration.kind, 'silero');
  assert.equal(core.calibration.scale, 1);
  assert.ok(core.calibration.silenceThreshold < core.calibration.speechThreshold);
});

test('energy core adapts its threshold to the room and still detects speech', () => {
  const core = createEnergyCore();
  const p = player(core);
  p.play(0.005, 3000);
  const floor = core.calibration.noiseFloor;
  assert.ok(floor > 0);
  // The gate re-fires `end` while the room stays quiet, so look from the first start.
  const afterStart = () => p.events.map((e) => e.event).slice(p.events.findIndex((e) => e.event === 'start'));
  p.play(0.2, 400);
  assert.deepEqual(afterStart(), ['start']);
  p.play(0.005, 1200);
  assert.deepEqual(afterStart(), ['start', 'end']);
  assert.equal(core.calibration.kind, 'energy');
});

test('the same edge logic backs both engines', () => {
  // Same timings, different scales: the edges land on the same frames.
  const energy = player(createEnergyCore());
  const silero = player(createSileroCore());
  energy.play(0.006, 3000);
  silero.play(0.02, 3000);
  energy.play(0.25, 400);
  silero.play(0.9, 400);
  const firstStart = (p: ReturnType<typeof player>) => p.events.find((e) => e.event === 'start')?.at;
  assert.ok(firstStart(energy) !== undefined);
  assert.equal(firstStart(energy), firstStart(silero));
});

test('resolveVadKind defaults to energy and flags unknown names', () => {
  assert.deepEqual(resolveVadKind(undefined), { kind: 'energy' });
  assert.deepEqual(resolveVadKind(''), { kind: 'energy' });
  assert.deepEqual(resolveVadKind(' Silero '), { kind: 'silero' });
  assert.deepEqual(resolveVadKind('webrtc'), { kind: 'energy', unknown: 'webrtc' });
});
