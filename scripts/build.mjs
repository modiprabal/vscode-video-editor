import * as esbuild from "esbuild";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

await fs.promises.mkdir(path.join(root, "dist"), { recursive: true });
await fs.promises.mkdir(path.join(root, "media"), { recursive: true });

// 1. Bundle VS Code Extension Host (Node CJS, externalizing 'vscode')
await esbuild.build({
  entryPoints: [path.join(root, "src", "extension.js")],
  bundle: true,
  platform: "node",
  target: "node18",
  format: "cjs",
  external: ["vscode"],
  outfile: path.join(root, "dist", "extension.js"),
  sourcemap: false,
  minify: true,
});

// 2. Bundle Webview Client JS (Browser IIFE with gifenc, mp4-muxer, webm-muxer)
await esbuild.build({
  entryPoints: [path.join(root, "src", "webview", "editor.js")],
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "iife",
  outfile: path.join(root, "media", "editor.bundle.js"),
  sourcemap: false,
  minify: true,
});

const extStat = await fs.promises.stat(path.join(root, "dist", "extension.js"));
const webStat = await fs.promises.stat(path.join(root, "media", "editor.bundle.js"));
console.log(
  `Built dist/extension.js (${(extStat.size / 1024).toFixed(1)} KB) and media/editor.bundle.js (${(webStat.size / 1024).toFixed(1)} KB)`
);
