/**
 * Turns a score stream into utterance edges. Shared by every engine, so a
 * switch of detector changes what the score *means*, never how long we wait
 * before believing it.
 */

import type { VadEvent, VadTuning } from './types.ts';

/**
 * A dip this short inside a word does not restart the onset timer. "Stop" has a
 * closed-mouth gap before the "p"; without this neither half lasted long enough
 * to count as speech and the word was never heard.
 */
const ONSET_GAP_MS = 120;

export function createEdgeDetector() {
  let speechSince: number | null = null;
  let belowSince: number | null = null;
  let silenceSince: number | null = null;
  let speaking = false;
  let lastVoiceAt = 0;

  return {
    push(
      score: number,
      now: number,
      thresholds: { speech: number; silence: number },
      tuning: Pick<VadTuning, 'speechDuration' | 'silenceDuration'>
    ): VadEvent[] {
      const events: VadEvent[] = [];

      // Sustained speech -> start.
      if (score >= thresholds.speech) {
        lastVoiceAt = now;
        belowSince = null;
        speechSince ??= now;
        if (!speaking && now - speechSince >= tuning.speechDuration) {
          speaking = true;
          events.push('start');
        }
      } else {
        belowSince ??= now;
        if (now - belowSince > ONSET_GAP_MS) speechSince = null;
      }

      // Continuous silence -> end. Cleared on firing so the next quiet frame
      // arms a fresh window (it re-fires every window while the room stays quiet).
      if (score < thresholds.silence) {
        silenceSince ??= now;
        if (now - silenceSince >= tuning.silenceDuration) {
          silenceSince = null;
          speaking = false;
          events.push('end');
        }
      } else {
        silenceSince = null;
      }
      return events;
    },
    /** Last moment the score was at or above the speech threshold. */
    get lastVoiceAt() {
      return lastVoiceAt;
    },
    reset() {
      speechSince = null;
      belowSince = null;
      silenceSince = null;
      speaking = false;
    },
  };
}
