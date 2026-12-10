import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "node_modules", "onnxruntime-web", "dist");
const destDir = path.join(root, "public", "ort");

if (fs.existsSync(srcDir)) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const name of fs.readdirSync(srcDir)) {
    if (name.startsWith("ort-wasm-") && (name.endsWith(".wasm") || name.endsWith(".mjs"))) {
      fs.copyFileSync(path.join(srcDir, name), path.join(destDir, name));
    }
  }
}
