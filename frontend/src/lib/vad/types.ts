/**
 * The contract every speech detector fulfils. Nothing outside `lib/vad/` should
 * know which one is running: the hook, the debug meter and the offline
 * simulator all talk to these types.
 *
 * A detector is two halves, kept apart so each can be tested alone:
 *
 *  - a **source** turns the microphone into a stream of scores, one per frame
 *    (RMS volume for the energy gate, speech probability for Silero), and
 *  - a **core** is a plain function of (score, time) that decides when an
 *    utterance starts and ends. No browser in it, so a recorded clip can be
 *    replayed through it offline.
 */

/** The score's scale and thresholds, for the meter and the idle watchdog. */
export interface VadCalibration {
  /** Which engine produced this, for labels and diagnostics. */
  kind: VadKind;
  /** Score the detector considers background (0 when it has no such notion). */
  noiseFloor: number;
  /** A score at or above this counts as speech. */
  speechThreshold: number;
  /** A score below this counts as silence. */
  silenceThreshold: number;
  /** Score that fills the level meter: loud speech in RMS, 1 for a probability. */
  scale: number;
}

export interface VadTuning {
  /** ms of sustained speech before `start`. */
  speechDuration: number;
  /** ms of continuous silence before `end`. */
  silenceDuration: number;
  /** Energy only: multiply the measured noise floor by this for the speech threshold. */
  speechFactor: number;
  /** Energy only: multiply the measured noise floor by this for the silence threshold. */
  silenceFactor: number;
}

export type VadEvent = 'start' | 'end';

export type VadKind = 'energy' | 'silero';

export interface VadCore {
  /** Feed one frame's score; returns the edges it triggers, if any. */
  push(score: number, now: number, tuning: VadTuning): VadEvent[];
  readonly calibration: VadCalibration;
  /** Last moment the score was at or above the speech threshold. */
  readonly lastVoiceAt: number;
  reset(): void;
}

/** What a source gets to work with. The hook owns these; a source must not close them. */
export interface VadInput {
  stream: MediaStream;
  audioContext: AudioContext;
  /** Already wired to the stream (the visualiser uses it too). */
  analyser: AnalyserNode;
}

export interface VadSource {
  /** Stop delivering scores and release what this source created. */
  stop(): Promise<void> | void;
}

export interface VadEngine {
  readonly kind: VadKind;
  /** Calibration before any audio has been seen. */
  readonly initialCalibration: VadCalibration;
  createCore(): VadCore;
  /**
   * Start delivering one score per frame. May take a while (a neural model has
   * to load) and may reject; the caller falls back to the energy gate.
   */
  start(input: VadInput, onScore: (score: number) => void): Promise<VadSource>;
}
