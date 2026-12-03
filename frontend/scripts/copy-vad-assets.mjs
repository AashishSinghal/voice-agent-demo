// Copies what the Silero VAD needs at run time (model, audio worklet, onnxruntime
// wasm) from node_modules into public/vad/, where the browser fetches it from.
// public/vad/ is generated and git-ignored; this runs before `dev` and `build`.
// The files are small enough to copy on every run, and the energy engine ignores them.
import { cpSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'vad');

// Package paths, not require.resolve: onnxruntime-web does not export its package.json.
const vadDist = join(root, 'node_modules', '@ricky0123', 'vad-web', 'dist');
const ortDist = join(root, 'node_modules', 'onnxruntime-web', 'dist');

const files = [
  [vadDist, 'vad.worklet.bundle.min.js'],
  [vadDist, 'silero_vad_v5.onnx'],
  [ortDist, 'ort-wasm-simd-threaded.wasm'],
  [ortDist, 'ort-wasm-simd-threaded.mjs'],
];

mkdirSync(out, { recursive: true });
for (const [dir, name] of files) {
  const from = join(dir, name);
  if (!existsSync(from)) throw new Error(`Missing ${from}; did the package layout change?`);
  cpSync(from, join(out, name));
}
console.log(`Copied ${files.length} VAD assets to public/vad/`);
