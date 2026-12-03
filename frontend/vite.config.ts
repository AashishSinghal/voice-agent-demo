import { defineConfig } from "vite";
import path from "path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createReadStream, existsSync } from "fs";
import type { Plugin } from "vite";

/**
 * Dev only: serve the Silero assets in `public/vad/` as plain files.
 * onnxruntime loads its `.mjs` with a dynamic import(), and Vite's dev server
 * rejects an import of anything under /public ("?import" is appended). A
 * production build serves them as static files and needs none of this.
 */
const MIME: Record<string, string> = {
	".mjs": "text/javascript",
	".js": "text/javascript",
	".wasm": "application/wasm",
	".onnx": "application/octet-stream",
};
const serveVadAssets = (): Plugin => ({
	name: "serve-vad-assets",
	apply: "serve",
	configureServer(server) {
		server.middlewares.use("/vad", (req, res, next) => {
			const name = path.basename((req.url ?? "").split("?")[0]);
			const file = path.resolve(__dirname, "public/vad", name);
			if (!name || !existsSync(file)) return next();
			res.setHeader("Content-Type", MIME[path.extname(name)] ?? "application/octet-stream");
			createReadStream(file).pipe(res);
		});
	},
});

// https://vite.dev/config/
export default defineConfig({
	plugins: [react(), tailwindcss(), serveVadAssets()],
	resolve: {
		alias: {
			"@": path.resolve(__dirname, "./src"),
		},
	},
});
