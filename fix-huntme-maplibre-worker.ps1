$ErrorActionPreference = 'Stop'

$projectRoot = (Get-Location).Path
$frontendRoot = Join-Path $projectRoot 'frontend'
$packagePath = Join-Path $frontendRoot 'package.json'
$mapPath = Join-Path $frontendRoot 'components\map\ArenaMap.tsx'

if (-not (Test-Path $packagePath)) {
    throw "Could not find frontend/package.json. Run this script from the HuntMe repository root."
}
if (-not (Test-Path $mapPath)) {
    throw "Could not find frontend/components/map/ArenaMap.tsx. Run this script from the HuntMe repository root."
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item $packagePath "$packagePath.bak-$stamp"
Copy-Item $mapPath "$mapPath.bak-$stamp"

# Add predev/prebuild lifecycle hooks so the exact MapLibre worker files are copied
# from node_modules into public before local development and production builds.
$package = Get-Content -Raw $packagePath | ConvertFrom-Json
if (-not $package.scripts) {
    $package | Add-Member -MemberType NoteProperty -Name scripts -Value ([pscustomobject]@{})
}
$copyCommand = 'node scripts/copy-maplibre-worker.mjs'
foreach ($hook in @('predev', 'prebuild')) {
    $current = $package.scripts.$hook
    if (-not $current) {
        $package.scripts | Add-Member -MemberType NoteProperty -Name $hook -Value $copyCommand -Force
    } elseif ($current -notmatch 'copy-maplibre-worker\.mjs') {
        $package.scripts.$hook = "$copyCommand && $current"
    }
}
$packageJson = ConvertTo-Json -InputObject $package -Depth 100
[System.IO.File]::WriteAllText($packagePath, $packageJson + "`r`n", [System.Text.UTF8Encoding]::new($false))

# Install a small Node script that copies BOTH files. The worker imports its sibling
# maplibre-gl-shared.mjs, so they must stay together in the same public directory.
$scriptsDir = Join-Path $frontendRoot 'scripts'
New-Item -ItemType Directory -Force -Path $scriptsDir | Out-Null
$copyScriptPath = Join-Path $scriptsDir 'copy-maplibre-worker.mjs'
$copyScript = @'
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
'@
[System.IO.File]::WriteAllText($copyScriptPath, $copyScript, [System.Text.UTF8Encoding]::new($false))

# Register the same-origin worker URL before any MapLibre Map is constructed.
$mapSource = Get-Content -Raw $mapPath
$anchor = 'import type { Polygon } from "@/types/api";'
$workerSetup = @'

// Serve MapLibre's worker from public/ so Next.js/Turbopack does not rewrite
// the worker's sibling shared-module URL incorrectly.
maplibregl.setWorkerUrl(
  `/vendor/maplibre-gl/${maplibregl.getVersion()}/maplibre-gl-worker.mjs`,
);
'@
if ($mapSource -notmatch 'maplibregl\.setWorkerUrl\(') {
    if (-not $mapSource.Contains($anchor)) {
        throw "Could not find the expected import anchor in ArenaMap.tsx. Backups were created; no map component change was made."
    }
    $mapSource = $mapSource.Replace($anchor, $anchor + $workerSetup)
    [System.IO.File]::WriteAllText($mapPath, $mapSource, [System.Text.UTF8Encoding]::new($false))
}

Write-Host "MapLibre worker fix applied." -ForegroundColor Green
Write-Host "Backups: package.json.bak-$stamp and ArenaMap.tsx.bak-$stamp"
Write-Host "Next: docker compose build huntme-frontend; docker compose up -d"
