import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const packageJsonPath = resolve("node_modules/maplibre-gl/package.json");
if (!existsSync(packageJsonPath)) {
  throw new Error(`MapLibre package not found at ${packageJsonPath}. Run npm ci first.`);
}

const { version } = JSON.parse(readFileSync(packageJsonPath, "utf8"));
if (!version) throw new Error("Could not read the installed MapLibre version.");

const sourceDir = resolve("node_modules/maplibre-gl/dist");
const targetDir = resolve("public/vendor/maplibre-gl", version);
const workerFiles = ["maplibre-gl-worker.mjs", "maplibre-gl-shared.mjs"];

mkdirSync(targetDir, { recursive: true });
for (const file of workerFiles) {
  const source = join(sourceDir, file);
  if (!existsSync(source)) {
    throw new Error(`Required MapLibre worker file is missing: ${source}`);
  }
  copyFileSync(source, join(targetDir, file));
}

console.log(`Copied MapLibre ${version} worker files to public/vendor/maplibre-gl/${version}/`);