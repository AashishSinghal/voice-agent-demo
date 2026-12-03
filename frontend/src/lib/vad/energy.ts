/**
 * The energy gate: speech is "louder than the room".
 *
 * Thresholds are derived from the room rather than hardcoded. Microphone gain
 * varies by an order of magnitude across machines: a level that is obviously
 * speech on one laptop is below the noise floor on another, and a fixed
 * threshold either ignores normal speech or triggers on the fan. The floor is
 * estimated as a low percentile of recent frames: speech is the minority of
 * samples in a window, so percentiles survive someone talking through the
 * calibration.
 *
 * The score is time-domain RMS, not a mean over frequency bins: the bin average
 * is dominated by near-silent high bins and reads roughly the same whether you
 * are talking or not.
 */

import { createEdgeDetector } from './edges.ts';
import type { VadCalibration, VadCore, VadEngine, VadEvent, VadTuning } from './types.ts';

/** Absolute bounds, so a dead-silent room cannot drive thresholds to zero. */
const MIN_SPEECH_RMS = 0.010;
const MAX_SPEECH_RMS = 0.12;
const MIN_SILENCE_RMS = 0.006;

/** Frames kept for the floor estimate (~50ms apart, so about 3 seconds). */
const FLOOR_WINDOW = 60;
const FLOOR_SAMPLE_MS = 50;
const FLOOR_PERCENTILE = 0.25;

/** Full scale of the level meter: loud speech, as an RMS. */
const METER_SCALE_RMS = 0.35;

const INITIAL_CALIBRATION: VadCalibration = {
  kind: 'energy',
  noiseFloor: 0,
  speechThreshold: MIN_SPEECH_RMS,
  silenceThreshold: MIN_SILENCE_RMS,
  scale: METER_SCALE_RMS,
};

export function createEnergyCore(): VadCore {
  const edges = createEdgeDetector();
  let floorSamples: number[] = [];
  let lastFloorSampleAt = 0;
  let calibration: VadCalibration = INITIAL_CALIBRATION;

  function updateNoiseFloor(rms: number, now: number, tuning: VadTuning) {
    if (now - lastFloorSampleAt < FLOOR_SAMPLE_MS) return;
    lastFloorSampleAt = now;

    floorSamples.push(rms);
    if (floorSamples.length > FLOOR_WINDOW) floorSamples.shift();
    if (floorSamples.length < 8) return;

    const sorted = [...floorSamples].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * FLOOR_PERCENTILE)];
    calibration = {
      ...INITIAL_CALIBRATION,
      noiseFloor: floor,
      speechThreshold: Math.min(MAX_SPEECH_RMS, Math.max(MIN_SPEECH_RMS, floor * tuning.speechFactor)),
      silenceThreshold: Math.max(MIN_SILENCE_RMS, floor * tuning.silenceFactor),
    };
  }

  return {
    push(rms: number, now: number, tuning: VadTuning): VadEvent[] {
      updateNoiseFloor(rms, now, tuning);
      return edges.push(
        rms,
        now,
        { speech: calibration.speechThreshold, silence: calibration.silenceThreshold },
        tuning
      );
    },
    get calibration() {
      return calibration;
    },
    get lastVoiceAt() {
      return edges.lastVoiceAt;
    },
    reset() {
      floorSamples = [];
      lastFloorSampleAt = 0;
      edges.reset();
    },
  };
}

export const energyEngine: VadEngine = {
  kind: 'energy',
  initialCalibration: INITIAL_CALIBRATION,
  createCore: createEnergyCore,

  /** Read the RMS off the analyser once per animation frame. */
  async start({ analyser }, onScore) {
    const data = new Uint8Array(analyser.fftSize);
    let frame: number | null = null;

    const tick = () => {
      analyser.getByteTimeDomainData(data);
      // 128 is the zero line for 8-bit time-domain samples.
      let sumSquares = 0;
      for (let i = 0; i < data.length; i++) {
        const sample = (data[i] - 128) / 128;
        sumSquares += sample * sample;
      }
      onScore(Math.sqrt(sumSquares / data.length));
      frame = requestAnimationFrame(tick);
    };
    tick();

    return {
      stop() {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
      },
    };
  },
};
