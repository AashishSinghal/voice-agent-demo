/**
 * Which speech detector runs, chosen once at build time:
 *
 *   VITE_VAD=energy   adaptive RMS noise gate (default; no model, no download)
 *   VITE_VAD=silero   Silero neural VAD via @ricky0123/vad-web
 *
 * Everything else imports from here and sees only the types in `types.ts`.
 */

import { energyEngine, createEnergyCore } from './energy.ts';
import { sileroEngine } from './silero.ts';
import type { VadEngine, VadInput, VadKind, VadSource } from './types.ts';

export type { VadCalibration, VadCore, VadEvent, VadKind, VadTuning } from './types.ts';
export { createEnergyCore };

const ENGINES: Record<VadKind, VadEngine> = {
  energy: energyEngine,
  silero: sileroEngine,
};

/** Read the engine name, falling back to energy on anything unrecognised. */
export function resolveVadKind(value: string | undefined): { kind: VadKind; unknown?: string } {
  const name = value?.trim().toLowerCase();
  if (!name) return { kind: 'energy' };
  if (name in ENGINES) return { kind: name as VadKind };
  return { kind: 'energy', unknown: name };
}

const selection = resolveVadKind(import.meta.env?.VITE_VAD as string | undefined);
if (selection.unknown) {
  console.warn(`Unknown VITE_VAD "${selection.unknown}"; using the energy gate.`);
}

/** The configured engine. */
export const vadEngine: VadEngine = ENGINES[selection.kind];

export interface VadSession {
  /** What is actually running, which differs from the configured engine after a fallback. */
  kind: VadKind;
  /** Set when the configured engine failed to start and the energy gate took over. */
  fallbackReason?: string;
  stop(): Promise<void>;
}

/**
 * Start the configured detector and route its scores through its core.
 *
 * If the engine cannot start (model or wasm missing, blocked, out of memory) the
 * call carries on with the energy gate rather than going deaf. `onFrame`
 * receives the core that owns each score, so a caller never feeds one engine's
 * scores to another's thresholds.
 */
export async function startVad(
  input: VadInput,
  onFrame: (score: number, core: ReturnType<VadEngine['createCore']>) => void
): Promise<VadSession> {
  // Frames can arrive before `start` resolves; they still belong to this core.
  const begin = (engine: VadEngine): Promise<VadSource> => {
    const core = engine.createCore();
    return engine.start(input, (score) => onFrame(score, core));
  };

  try {
    const source = await begin(vadEngine);
    return { kind: vadEngine.kind, stop: async () => void (await source.stop()) };
  } catch (error) {
    if (vadEngine.kind === 'energy') throw error;
    const source = await begin(energyEngine);
    return {
      kind: 'energy',
      fallbackReason: error instanceof Error ? error.message : String(error),
      stop: async () => void (await source.stop()),
    };
  }
}
