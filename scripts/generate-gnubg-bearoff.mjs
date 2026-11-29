/* SPDX-License-Identifier: GPL-3.0-or-later */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const sourceLock = JSON.parse(
  readFileSync(
    path.join(repositoryRoot, "third_party/gnubg/source-lock.json"),
    "utf8",
  ),
);
const sourceRoot = path.join(
  repositoryRoot,
  "third_party/gnubg/work",
  `gnubg-${sourceLock.version}`,
);
const nativeRoot = path.join(repositoryRoot, "native/gnubg");
const compatibilityRoot = path.join(nativeRoot, "wasm-compat");
const generatedRoot = path.join(repositoryRoot, "build/gnubg/generated");
const toolRoot = path.join(repositoryRoot, "build/gnubg/bearoff-tool");
const osOutput = path.join(generatedRoot, "gnubg_os0.bd");
const tsOutput = path.join(generatedRoot, "gnubg_ts0.bd");
const metadataOutput = path.join(generatedRoot, "bearoff-info.json");
const compiler = process.env.CC || "cc";
const EXPECTED_BEAROFF = {
  oneSided: {
    size: 1_465_788,
    sha256: "38089567e87a681682bb4ff53f30d781af215fc04debbdff3f61b6db68547a49",
  },
  twoSided: {
    size: 6_830_248,
    sha256: "9eac8a2c697dae8a09f2e5653022084b9e725df6c32950cb5299b273fc64500f",
  },
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repositoryRoot,
    encoding: "utf8",
    stdio: options.capture ? "pipe" : "inherit",
  });
  if (result.error?.code === "ENOENT") {
    throw new Error(
      `${command} was not found; a C compiler is required to generate GNUbg bearoff databases`,
    );
  }
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const detail = options.capture
      ? `\n${result.stderr || result.stdout}`
      : "";
    throw new Error(
      `${command} exited with status ${result.status}${detail}`,
    );
  }
  return options.capture ? result.stdout.trim() : "";
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function fileInfo(file) {
  const bytes = readFileSync(file);
  return {
    file: path.relative(repositoryRoot, file),
    size: bytes.length,
    gzipSize: gzipSync(bytes, { level: 9 }).length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

run(process.execPath, [
  path.join(repositoryRoot, "scripts/prepare-gnubg-source.mjs"),
]);
run(process.execPath, [
  path.join(repositoryRoot, "scripts/generate-gnubg-met.mjs"),
]);

// Reuse verified generated databases if they already exist for this GNUbg archive.
if (
  existsSync(osOutput) &&
  existsSync(tsOutput) &&
  existsSync(metadataOutput) &&
  !process.argv.includes("--force")
) {
  try {
    const existing = JSON.parse(readFileSync(metadataOutput, "utf8"));
    if (
      existing.gnubgVersion === sourceLock.version &&
      existing.archiveSha256 === sourceLock.archive.sha256 &&
      existing.oneSided?.size === EXPECTED_BEAROFF.oneSided.size &&
      existing.oneSided?.sha256 === EXPECTED_BEAROFF.oneSided.sha256 &&
      existing.twoSided?.size === EXPECTED_BEAROFF.twoSided.size &&
      existing.twoSided?.sha256 === EXPECTED_BEAROFF.twoSided.sha256 &&
      statSync(osOutput).size === EXPECTED_BEAROFF.oneSided.size &&
      sha256File(osOutput) === EXPECTED_BEAROFF.oneSided.sha256 &&
      statSync(tsOutput).size === EXPECTED_BEAROFF.twoSided.size &&
      sha256File(tsOutput) === EXPECTED_BEAROFF.twoSided.sha256
    ) {
      console.log(
        `Reusing verified GNUbg bearoff databases (${existing.oneSided.size} + ${existing.twoSided.size} bytes)`,
      );
      process.exit(0);
    }
  } catch {
    // Regenerate cleanly if cached metadata is invalid.
  }
}

rmSync(toolRoot, { recursive: true, force: true });
mkdirSync(toolRoot, { recursive: true });
mkdirSync(generatedRoot, { recursive: true });

const evaluatorSources = [
  "eval.c",
  "positionid.c",
  "matchequity.c",
  "matchid.c",
  "mtsupport.c",
  "bearoffgammon.c",
  "bearoff.c",
  "lib/neuralnet.c",
  "lib/isaac.c",
  "lib/md5.c",
  "lib/cache.c",
  "lib/inputs.c",
].map((source) => path.join(sourceRoot, source));

const runtimeSource = path.join(nativeRoot, "gnubg_wasm_runtime.c");
const toolSource = path.join(nativeRoot, "gnubg_bearoff_tool.c");
const commonFlags = [
  "-std=c11",
  "-O2",
  "-ffp-contract=off",
  "-DHAVE_CONFIG_H",
  "-DBGC_EMBEDDED_KAZAROSS_MET=1",
  "-DBGC_EXTERNAL_TEMP_FILE=1",
  "-DBGC_EVAL_CACHE_ENTRIES=65536",
  "-DBGC_PRUNE_CACHE_ENTRIES=8192",
  "-DBUILD_DATE=0",
  `-I${compatibilityRoot}`,
  `-I${generatedRoot}`,
  `-I${sourceRoot}`,
  `-I${path.join(sourceRoot, "lib")}`,
  `-I${nativeRoot}`,
];

const toolBinary = path.join(toolRoot, "gnubg-bearoff-gen");
const objects = [];
for (const source of [...evaluatorSources, runtimeSource, toolSource]) {
  const objectFile = path.join(
    toolRoot,
    `${path.relative(repositoryRoot, source).replaceAll("/", "__").replace(/\.c$/u, ".o")}`,
  );
  run(compiler, [...commonFlags, "-c", source, "-o", objectFile]);
  objects.push(objectFile);
}
run(compiler, ["-O2", ...objects, "-lm", "-o", toolBinary]);

const osTemp = path.join(toolRoot, "gnubg_os0.bd");
const tsTemp = path.join(toolRoot, "gnubg_ts0.bd");
run(toolBinary, [toolRoot, osTemp, tsTemp]);

// Verify headers and pinned digests in toolRoot before publishing into generatedRoot.
const osHeader = readFileSync(osTemp).subarray(0, 40).toString("ascii");
const tsHeader = readFileSync(tsTemp).subarray(0, 40).toString("ascii");
if (!osHeader.startsWith("gnubg-OS-06-15-1-1-0")) {
  throw new Error(`Unexpected one-sided bearoff header: ${JSON.stringify(osHeader)}`);
}
if (!tsHeader.startsWith("gnubg-TS-06-06-1")) {
  throw new Error(`Unexpected two-sided bearoff header: ${JSON.stringify(tsHeader)}`);
}

const tempOneSided = fileInfo(osTemp);
const tempTwoSided = fileInfo(tsTemp);
if (
  tempOneSided.size !== EXPECTED_BEAROFF.oneSided.size ||
  tempOneSided.sha256 !== EXPECTED_BEAROFF.oneSided.sha256
) {
  throw new Error(
    `Generated gnubg_os0.bd did not match pinned digest: size=${tempOneSided.size} sha256=${tempOneSided.sha256}`,
  );
}
if (
  tempTwoSided.size !== EXPECTED_BEAROFF.twoSided.size ||
  tempTwoSided.sha256 !== EXPECTED_BEAROFF.twoSided.sha256
) {
  throw new Error(
    `Generated gnubg_ts0.bd did not match pinned digest: size=${tempTwoSided.size} sha256=${tempTwoSided.sha256}`,
  );
}

renameSync(osTemp, osOutput);
renameSync(tsTemp, tsOutput);
const oneSided = { ...tempOneSided, file: path.relative(repositoryRoot, osOutput) };
const twoSided = { ...tempTwoSided, file: path.relative(repositoryRoot, tsOutput) };
writeFileSync(
  metadataOutput,
  `${JSON.stringify(
    {
      id: "gnubg-os0-ts0-1.08.003",
      gnubgVersion: sourceLock.version,
      archiveSha256: sourceLock.archive.sha256,
      oneSided,
      twoSided,
      totalSize: oneSided.size + twoSided.size,
      totalGzipSize: oneSided.gzipSize + twoSided.gzipSize,
    },
    null,
    2,
  )}\n`,
);

console.log(
  `Generated GNUbg bearoff databases: os0=${oneSided.size} B (gz ${oneSided.gzipSize} B, sha256=${oneSided.sha256}), ts0=${twoSided.size} B (gz ${twoSided.gzipSize} B, sha256=${twoSided.sha256})`,
);
