// Token Launch Radar — entrypoint (Node 22, standard library only).
//
// Reads the sealed snapshot, scores every launch candidate with the model in
// lib/model.ts, writes the ranked board to /output/board.json and the
// dashboard's data to /output/data.js, copies dashboard/ and screenshots/ to
// /output, and writes /output/dossier.json with the vendored make.fun
// library. The program runs twice and must write the same bytes both times:
// no clocks, no randomness, no network.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pageDataScript, readSnapshot, scoreBoard, validateBoard } from "./lib/model.ts";
import { buildDossier } from "./vendor/makefun-board.ts";

const here = fileURLToPath(new URL(".", import.meta.url));

const TEXT_MAX_BYTES = 65_536;
const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const SHOT_MAX_BYTES = 524_288;
const SHOT_LONG_SIDE = 1440;
const SHOT_SHORT_SIDE = 800;

/** `--name <value>` or `--name=<value>` out of the arguments, else fallback. */
function option(name: string, fallback: string): string {
  const argv = process.argv;
  const at = argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1]!;
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

function fail(message: string): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(1);
}

const inputArg = option("input", "/input");
const inputFile = inputArg.endsWith(".json") ? inputArg : join(inputArg, "snapshot.json");
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile}; pass --input <snapshot.json|directory>`);
const outDir = option("output", process.env.MAKEFUN_OUTPUT_DIR ?? "/output");

const snapshot = readSnapshot(readFileSync(inputFile, "utf8"));
const { board, radar } = scoreBoard(snapshot);
const issue = validateBoard(board, snapshot);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "board.json"), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, "data.js"), pageDataScript(radar));

/** Copy a directory's regular files into `to`, skipping dot-names. */
function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith(".")) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashboardFiles = copyDir(join(here, "dashboard"), join(outDir, "dashboard"));
const shots = copyDir(join(here, "screenshots"), join(outDir, "screenshots"));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} image(s); hand in 3: the board, a detail view and a filtered view`);

/** Read a PNG's pixel size from its IHDR chunk; null when it is not a PNG. */
function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

let dashboardBytes = 0;
for (const name of dashboardFiles) dashboardBytes += statSync(join(outDir, "dashboard", name)).size;
if (dashboardBytes > TEXT_MAX_BYTES) fail(`dashboard source is ${dashboardBytes} bytes, past the ${TEXT_MAX_BYTES} the judge reads`);

for (const name of shots) {
  if (!SHOT_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
  const path = join(outDir, "screenshots", name);
  const bytes = readFileSync(path);
  if (bytes.length > SHOT_MAX_BYTES) fail(`screenshots/${name} is ${bytes.length} bytes, past the ${SHOT_MAX_BYTES} cap`);
  const size = pngSize(bytes);
  if (size === null) fail(`screenshots/${name} is not a PNG`);
  const longSide = Math.max(size.width, size.height);
  const shortSide = Math.min(size.width, size.height);
  if (longSide > SHOT_LONG_SIDE || shortSide < SHOT_SHORT_SIDE) {
    fail(`screenshots/${name} is ${size.width}x${size.height}; long side at most ${SHOT_LONG_SIDE}, short side at least ${SHOT_SHORT_SIDE}`);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(
  join(outDir, "dossier.json"),
  buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES, screenshots: { max: 4, max_bytes: SHOT_MAX_BYTES }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} watchlist)\n` +
    `token radar: wrote ${join(outDir, "board.json")}, ${join(outDir, "data.js")}, ${join(outDir, "dashboard")} (${dashboardFiles.length} files, ${dashboardBytes} bytes), ${join(outDir, "screenshots")} (${shots.length} images) and ${join(outDir, "dossier.json")}\n`,
);
