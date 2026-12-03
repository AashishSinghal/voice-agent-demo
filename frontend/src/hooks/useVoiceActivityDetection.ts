import { useEffect, useRef, useCallback } from 'react';
import { diag } from '../lib/diagnostics';
import { startVad, vadEngine, type VadCalibration, type VadCore } from '../lib/vad';

interface UseVADOptions {
  /** Silence long enough to treat the caller's turn as finished. */
  onSpeechEnd?: () => void;
  /** Sustained speech — drives barge-in. */
  onSpeechStart?: () => void;
  /** ms of continuous silence before onSpeechEnd. */
  silenceDuration?: number;
  /** ms of sustained sound before onSpeechStart. */
  speechDuration?: number;
  /** Energy engine: multiply the measured noise floor by this for the speech threshold. */
  speechFactor?: number;
  /** Energy engine: multiply the measured noise floor by this for the silence threshold. */
  silenceFactor?: number;
}

/**
 * Microphone activity detection. This hook is the stable face of `lib/vad/`:
 * which detector actually runs (the RMS noise gate or the Silero neural model)
 * is chosen by `VITE_VAD`, and nothing here or in the callers depends on it.
 *
 * `levelRef` carries the active detector's score each frame (RMS volume or
 * speech probability) and `calibrationRef` says what that score is measured
 * against, so the meter and the idle watchdog read the same pair either way.
 */

export type { VadCalibration };

export const useVoiceActivityDetection = (
  audioStream: MediaStream | null,
  enabled: boolean,
  options: UseVADOptions
) => {
  const analyserRef = useRef<AnalyserNode | null>(null);
  const levelRef = useRef(0);
  const peakRef = useRef(0);
  /** Last moment the score was above the speech threshold. Combined with the
   *  onset this gives how long the caller was actually audible, which is what
   *  separates a real utterance from a clip of room tone. */
  const lastVoiceAtRef = useRef(0);
  const calibrationRef = useRef<VadCalibration>(vadEngine.initialCalibration);

  const {
    onSpeechEnd,
    onSpeechStart,
    silenceDuration = 900,
    speechDuration = 250,
    speechFactor = 3.0,
    silenceFactor = 1.8,
  } = options;

  const endRef = useRef(onSpeechEnd);
  const startRef = useRef(onSpeechStart);
  const tuningRef = useRef({ silenceDuration, speechDuration, speechFactor, silenceFactor });
  useEffect(() => {
    endRef.current = onSpeechEnd;
    startRef.current = onSpeechStart;
    tuningRef.current = { silenceDuration, speechDuration, speechFactor, silenceFactor };
  }, [onSpeechEnd, onSpeechStart, silenceDuration, speechDuration, speechFactor, silenceFactor]);

  /** One frame's score from whichever detector is running. */
  const handleScore = useCallback((score: number, core: VadCore) => {
    levelRef.current = score;
    if (score > peakRef.current) peakRef.current = score;

    const events = core.push(score, Date.now(), tuningRef.current);
    calibrationRef.current = core.calibration;
    lastVoiceAtRef.current = core.lastVoiceAt;
    diag.logLevel(score, core.calibration);

    for (const event of events) {
      if (event === 'start') {
        diag.log('vad', 'speech start', {
          engine: core.calibration.kind,
          score: Number(score.toFixed(4)),
          threshold: Number(core.calibration.speechThreshold.toFixed(4)),
          floor: Number(core.calibration.noiseFloor.toFixed(4)),
        });
        startRef.current?.();
      } else {
        diag.log('vad', 'speech end', { silenceWindowMs: tuningRef.current.silenceDuration });
        endRef.current?.();
      }
    }
  }, []);

  useEffect(() => {
    if (!audioStream || !enabled) return;

    // The analyser feeds the orb's visualiser whatever the detector is, so it
    // is created here and handed to the detector rather than the other way round.
    const audioContext = new AudioContext();
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.4;
    audioContext.createMediaStreamSource(audioStream).connect(analyser);

    analyserRef.current = analyser;
    peakRef.current = 0;
    calibrationRef.current = vadEngine.initialCalibration;

    let cancelled = false;
    const session = startVad({ stream: audioStream, audioContext, analyser }, (score, core) => {
      if (!cancelled) handleScore(score, core);
    })
      .then((started) => {
        if (cancelled) {
          return Promise.resolve(started.stop()).then(() => null);
        }
        diag.log('vad', 'started', { engine: started.kind, configured: vadEngine.kind });
        if (started.fallbackReason) {
          diag.log('vad', 'engine unavailable, using the energy gate', {
            configured: vadEngine.kind,
            reason: started.fallbackReason,
          });
        }
        return started;
      })
      .catch((error: unknown) => {
        diag.log('vad', 'failed to start', {
          reason: error instanceof Error ? error.message : String(error),
        });
        return null;
      });

    return () => {
      cancelled = true;
      analyserRef.current = null;
      levelRef.current = 0;
      // Stop the detector before closing the context it may be reading from.
      void session
        .then((started) => started?.stop())
        .finally(() => {
          if (audioContext.state !== 'closed') void audioContext.close();
          diag.log('vad', 'stopped');
        });
    };
  }, [audioStream, enabled, handleScore]);

  return {
    levelRef,
    peakRef,
    calibrationRef,
    lastVoiceAtRef,
    /** Live spectrum of the caller's voice, for the visualiser. */
    inputAnalyserRef: analyserRef,
  };
};
