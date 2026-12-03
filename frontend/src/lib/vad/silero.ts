/**
 * The neural gate: Silero VAD, run in the browser through `@ricky0123/vad-web`.
 *
 * Only the model is borrowed. vad-web has its own start/end logic with fixed
 * timers, but this app tunes those per call state (a barge-in needs a shorter
 * onset than a normal turn), so we take the per-frame speech probability and
 * hand it to the same edge detector the energy gate uses. Swapping engines then
 * changes what counts as speech, not how long we wait before believing it.
 *
 * The score is a probability, so there is no noise floor to measure and the
 * thresholds are fixed. Silero's own recommendation is 0.5 to start speech and
 * 0.35 to call it over.
 *
 * Cost: a ~2 MB model and ~12 MB of onnxruntime WebAssembly, fetched only when
 * this engine is selected (the import is dynamic, so the energy build never
 * pays for it). The assets are copied into `public/vad/` by
 * `scripts/copy-vad-assets.mjs`.
 */

import { createEdgeDetector } from './edges.ts';
import type { VadCalibration, VadCore, VadEngine, VadEvent, VadTuning } from './types.ts';

/** Probability at or above which a frame counts as speech. */
const SPEECH_PROBABILITY = 0.5;
/** Probability below which a frame counts as silence. Lower than the speech
 *  threshold so a word that wobbles around 0.5 does not flap. */
const SILENCE_PROBABILITY = 0.35;

const CALIBRATION: VadCalibration = {
  kind: 'silero',
  noiseFloor: 0,
  speechThreshold: SPEECH_PROBABILITY,
  silenceThreshold: SILENCE_PROBABILITY,
  scale: 1,
};

export function createSileroCore(): VadCore {
  const edges = createEdgeDetector();
  return {
    push(probability: number, now: number, tuning: VadTuning): VadEvent[] {
      return edges.push(
        probability,
        now,
        { speech: SPEECH_PROBABILITY, silence: SILENCE_PROBABILITY },
        tuning
      );
    },
    calibration: CALIBRATION,
    get lastVoiceAt() {
      return edges.lastVoiceAt;
    },
    reset() {
      edges.reset();
    },
  };
}

/** Where `scripts/copy-vad-assets.mjs` puts the model, worklet and wasm. */
function assetBase(): string {
  const configured = import.meta.env.VITE_VAD_ASSET_BASE as string | undefined;
  const base = configured || `${import.meta.env.BASE_URL}vad/`;
  return base.endsWith('/') ? base : `${base}/`;
}

export const sileroEngine: VadEngine = {
  kind: 'silero',
  initialCalibration: CALIBRATION,
  createCore: createSileroCore,

  async start({ stream, audioContext }, onScore) {
    const { MicVAD } = await import('@ricky0123/vad-web');
    const base = assetBase();

    const vad = await MicVAD.new({
      model: 'v5',
      baseAssetPath: base,
      onnxWASMBasePath: base,
      audioContext,
      // The call already owns the microphone. By default vad-web stops the
      // tracks of whatever stream it was given when it is destroyed, which
      // would cut the mic out from under the recorder.
      getStream: async () => stream,
      resumeStream: async () => stream,
      pauseStream: async () => {},
      onFrameProcessed: (probabilities) => onScore(probabilities.isSpeech),
    });
    await vad.start();

    return {
      stop: () => vad.destroy(),
    };
  },
};
