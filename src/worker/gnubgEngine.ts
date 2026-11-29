/* SPDX-License-Identifier: GPL-3.0-or-later */

import {
  BEP_ANALYSIS_SCHEMA_VERSION,
  BEP_ANALYSIS_LIMITS,
  BEP_GNUBG_BEAROFF_DATABASE_ID,
  BEP_GNUBG_BEAROFF_HEURISTIC_ID,
  BEP_RUNTIME_LIMITS,
  BEP_VERSION,
  type BepBoard,
  type BepAnalysisCandidate,
  type BepAnalysisProvenance,
  type BepAnalyzeCubeRequest,
  type BepAnalyzeCubeResult,
  type BepAnalyzeCheckerRequest,
  type BepAnalyzeCheckerResult,
  type BepBearoffProvenance,
  type BepCheckerLocation,
  type BepChooseTurnRequest,
  type BepChooseTurnResult,
  type BepCubeDecision,
  type BepCubeDecisionRequest,
  type BepCubeDecisionResult,
  type BepEngineError,
  type BepEngineSettings,
  type BepEngineMetadata,
  type BepHelloRequest,
  type BepHelloResult,
  type BepLoadBearoffRequest,
  type BepLoadBearoffResult,
  type BepPosition,
  type BepStrengthPreset,
  type Player,
} from "../protocol/types";
import {
  bepAnalysisCandidateId,
  bepCheckerAnalysisMatchesRequest,
  bepCubeAnalysisMatchesRequest,
  isBepAnalyzeCubeRequest,
  isBepAnalyzeCheckerRequest,
  isBepLoadBearoffRequest,
} from "../protocol/validation";

export interface GnubgBearoffAssetUrls {
  readonly oneSidedUrl: string;
  readonly twoSidedUrl: string;
  readonly oneSidedSha256: string;
  readonly twoSidedSha256: string;
  readonly approximateDownloadBytes: number;
  readonly approximateTransferBytes?: number;
}

export interface GnubgAssetUrls {
  readonly moduleUrl: string;
  readonly wasmUrl: string;
  readonly dataUrl: string;
  readonly bearoff?: GnubgBearoffAssetUrls;
}

export interface GnubgBearoffFetchOptions {
  readonly signal?: AbortSignal;
  readonly maxBytes?: number;
}

export type GnubgBearoffFetcher = (
  url: string,
  options?: GnubgBearoffFetchOptions,
) => Promise<Uint8Array>;

export interface GnubgWasmModule {
  HEAPU8: Uint8Array;
  FS?: {
    writeFile(path: string, data: Uint8Array): void;
    unlink(path: string): void;
  };
  _malloc(byteSize: number): number;
  _free(pointer: number): void;
  _bgc_wasm_abi_version(): number;
  _bgc_wasm_abi_descriptor_size(): number;
  _bgc_wasm_get_abi_descriptor(pointer: number, byteSize: number): number;
  _bgc_wasm_alloc(byteSize: number): number;
  _bgc_wasm_free(pointer: number): void;
  _bgc_wasm_init(
    arena: number,
    arenaSize: number,
    requestOffset: number,
    errorOffset: number,
  ): number;
  _bgc_wasm_load_bearoff?(
    arena: number,
    arenaSize: number,
    requestOffset: number,
    errorOffset: number,
  ): number;
  _bgc_wasm_choose_turn(
    arena: number,
    arenaSize: number,
    requestOffset: number,
    resultOffset: number,
    errorOffset: number,
  ): number;
  _bgc_wasm_decide_cube(
    arena: number,
    arenaSize: number,
    requestOffset: number,
    resultOffset: number,
    errorOffset: number,
  ): number;
  _bgc_wasm_reset(
    arena: number,
    arenaSize: number,
    errorOffset: number,
  ): number;
  _bgc_wasm_dispose(): void;
  _bgc_wasm_analysis_descriptor_size?(): number;
  _bgc_wasm_get_analysis_descriptor?(pointer: number, byteSize: number): number;
  _bgc_wasm_analyze_checker?(
    arena: number,
    arenaSize: number,
    requestOffset: number,
    resultOffset: number,
    errorOffset: number,
  ): number;
}

export type GnubgModuleFactory = (options: {
  readonly locateFile: (file: string) => string;
}) => Promise<GnubgWasmModule>;

export type GnubgModuleFactoryLoader = (
  moduleUrl: string,
) => Promise<GnubgModuleFactory>;

export class GnubgEngineError extends Error {
  public readonly bepError: BepEngineError;
  public readonly fatal: boolean;

  public constructor(
    bepError: BepEngineError,
    fatal: boolean,
    cause?: unknown,
  ) {
    super(bepError.message, cause === undefined ? undefined : { cause });
    this.name = "GnubgEngineError";
    this.bepError = bepError;
    this.fatal = fatal;
  }
}

const ABI_VERSION = 0x0001_0000;
const ABI_DESCRIPTOR_SIZE = 128;
const ANALYSIS_DESCRIPTOR_SIZE = 64;
const ANALYSIS_REQUEST_SIZE = 312;
const ANALYSIS_RESULT_SIZE = 64;
const ANALYSIS_CANDIDATE_SIZE = 152;
const ABI_ENDIANNESS_MARKER = 0x0102_0304;
const ARENA_SIZE = 512 * 1024;
const ERROR_SIZE = 256;
const CHOOSE_REQUEST_SIZE = 176;
const CANDIDATE_SIZE = 104;
const SCORE_SIZE = 8;
const CHOOSE_RESULT_SIZE = 32;
const CUBE_REQUEST_SIZE = 192;
const CUBE_RESULT_SIZE = 64;
const INIT_REQUEST_SIZE = 32;
const INIT_ERROR_OFFSET = INIT_REQUEST_SIZE;
const INIT_WEIGHTS_OFFSET = INIT_ERROR_OFFSET + ERROR_SIZE;
const WEIGHTS_PATH = "/gnubg/gnubg.weights";
const MATCH_EQUITY_PATH = "/gnubg/met/Kazaross-XG2.xml";
const BEAROFF_ONE_SIDED_PATH = "/gnubg/gnubg_os0.bd";
const BEAROFF_TWO_SIDED_PATH = "/gnubg/gnubg_ts0.bd";
const BEAROFF_DATABASE_ID = BEP_GNUBG_BEAROFF_DATABASE_ID;
const BEAROFF_HEURISTIC_ID = BEP_GNUBG_BEAROFF_HEURISTIC_ID;
const DEFAULT_MAX_BEAROFF_FILE_BYTES = 16 * 1024 * 1024;
const STATUS_OK = 0;
const GNUBG_WASM_MAX_MEMORY_MB = 128;
const MAXIMUM_CHECKER_CANDIDATES = 8;
const MAXIMUM_MINIMUM_TIME_MS = 500;
const MAXIMUM_DEPTH = 2;

const EXPECTED_DESCRIPTOR_FIELDS: readonly (readonly [number, number])[] = [
  [0, ABI_VERSION],
  [4, ABI_DESCRIPTOR_SIZE],
  [8, ABI_ENDIANNESS_MARKER],
  [12, 4],
  [16, 8],
  [20, 2],
  [24, 52],
  [28, 16],
  [32, 20],
  [36, 20],
  [40, 120],
  [44, 8],
  [48, 24],
  [52, CANDIDATE_SIZE],
  [56, 16],
  [60, SCORE_SIZE],
  [64, ERROR_SIZE],
  [68, INIT_REQUEST_SIZE],
  [72, CHOOSE_REQUEST_SIZE],
  [76, CHOOSE_RESULT_SIZE],
  [80, CUBE_REQUEST_SIZE],
  [84, CUBE_RESULT_SIZE],
];

const PLAYER = { white: 0, black: 1 } as const;
const CUBE_STATE = {
  available: 0,
  offered: 1,
  accepted: 2,
  declined: 3,
} as const;
const MATCH_MODE = { money: 0, match: 1 } as const;
const CRAWFORD = {
  none: 0,
  crawford: 1,
  "post-crawford": 2,
} as const;
const LOCATION = { point: 0, bar: 1, "borne-off": 2 } as const;
const STRENGTH: Readonly<Record<BepStrengthPreset, number>> = {
  beginner: 0,
  casual: 1,
  intermediate: 2,
  expert: 3,
  maximum: 4,
};
const CUBE_ACTION: Readonly<Record<BepCubeDecision, number>> = {
  double: 0,
  "no-double": 1,
  "too-good": 2,
  take: 3,
  pass: 4,
  beaver: 5,
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function safeBuildId(value: string | undefined): string {
  return value && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)
    ? value
    : "gnubg-1.08.003-wasm-abi1";
}

function optionalWebUrl(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return !url.username && !url.password &&
      (url.protocol === "https:" || url.protocol === "http:")
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

const sourceUrl = optionalWebUrl(import.meta.env.VITE_SOURCE_URL) ??
  "https://github.com/data-amateur/backgammon-engine-capsule";
const licenseUrl = optionalWebUrl(import.meta.env.VITE_LICENSE_URL) ??
  "https://github.com/data-amateur/backgammon-engine-capsule/blob/main/LICENSES/GPL-3.0-or-later.txt";

export const GNUBG_ENGINE_METADATA: BepEngineMetadata = {
  engineId: "gnubg-capsule",
  name: "GNU Backgammon",
  version: "1.08.003",
  buildId: safeBuildId(import.meta.env.VITE_BUILD_ID),
  protocolVersions: [BEP_VERSION],
  license: {
    spdxId: "GPL-3.0-or-later",
    name: "GNU General Public License v3.0 or later",
    sourceUrl,
    licenseUrl,
  },
  runtime: {
    transport: "iframe",
    approximateDownloadBytes: 1_367_862,
    approximateMemoryBytes: 33_554_432,
  },
  capabilities: {
    chooseTurn: true,
    cubeOffer: true,
    cubeResponse: true,
    positionEvaluation: false,
    moveRanking: true,
    rollout: false,
    matchPlay: true,
    moneyPlay: true,
    cancellation: true,
    deterministic: true,
    variations: ["standard"],
    strengthPresets: [
      "beginner",
      "casual",
      "intermediate",
      "expert",
      "maximum",
    ],
    analysis: {
      schemaVersions: [BEP_ANALYSIS_SCHEMA_VERSION],
      methods: ["analyze-checker", "analyze-cube"],
      profiles: ["quick-0ply-v1", "deep-2ply-v1"],
    },
  },
};

async function defaultFactoryLoader(
  moduleUrl: string,
): Promise<GnubgModuleFactory> {
  const namespace: unknown = await import(moduleUrl);
  if (
    typeof namespace !== "object" ||
    namespace === null ||
    !("default" in namespace) ||
    typeof namespace.default !== "function"
  ) {
    throw new Error("GNUbg module did not export a default factory");
  }
  return namespace.default as GnubgModuleFactory;
}

function engineError(
  code: BepEngineError["code"],
  message: string,
  retryable: boolean,
  fatal: boolean,
  cause?: unknown,
  details?: BepEngineError["details"],
): GnubgEngineError {
  return new GnubgEngineError(
    { code, message, retryable, ...(details ? { details } : {}) },
    fatal,
    cause,
  );
}

function assetError(message: string, cause?: unknown): GnubgEngineError {
  return engineError("asset-load-failed", message, true, true, cause);
}

function fatalError(message: string, cause?: unknown): GnubgEngineError {
  return engineError("engine-crash", message, true, true, cause);
}

function assertAbsoluteAssetUrl(value: string, label: string): void {
  try {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      (url.protocol !== "https:" && url.protocol !== "http:")
    ) {
      throw new Error("unsupported URL");
    }
  } catch (cause) {
    throw assetError(`${label} must be an absolute HTTP(S) URL`, cause);
  }
}

function currentView(
  module: GnubgWasmModule,
  pointer: number,
  size: number,
): DataView {
  if (
    !Number.isInteger(pointer) ||
    pointer <= 0 ||
    !Number.isInteger(size) ||
    size <= 0 ||
    pointer + size > module.HEAPU8.byteLength
  ) {
    throw fatalError("GNUbg exposed an invalid WebAssembly memory range");
  }
  return new DataView(
    module.HEAPU8.buffer,
    module.HEAPU8.byteOffset + pointer,
    size,
  );
}

function verifyDescriptor(module: GnubgWasmModule): void {
  if (
    module._bgc_wasm_abi_version() !== ABI_VERSION ||
    module._bgc_wasm_abi_descriptor_size() !== ABI_DESCRIPTOR_SIZE
  ) {
    throw engineError(
      "version-mismatch",
      "GNUbg WebAssembly ABI version is not supported",
      false,
      true,
    );
  }
  const pointer = module._malloc(ABI_DESCRIPTOR_SIZE);
  if (!pointer) {
    throw fatalError("Could not allocate the GNUbg ABI descriptor");
  }
  try {
    if (
      module._bgc_wasm_get_abi_descriptor(pointer, ABI_DESCRIPTOR_SIZE) !==
      STATUS_OK
    ) {
      throw engineError(
        "version-mismatch",
        "GNUbg WebAssembly ABI descriptor could not be read",
        false,
        true,
      );
    }
    const view = currentView(module, pointer, ABI_DESCRIPTOR_SIZE);
    for (const [offset, expected] of EXPECTED_DESCRIPTOR_FIELDS) {
      if (view.getUint32(offset, true) !== expected) {
        throw engineError(
          "version-mismatch",
          `GNUbg WebAssembly ABI descriptor differs at byte ${offset}`,
          false,
          true,
        );
      }
    }
    for (let offset = 88; offset < ABI_DESCRIPTOR_SIZE; offset += 4) {
      if (view.getUint32(offset, true) !== 0) {
        throw engineError(
          "version-mismatch",
          "GNUbg WebAssembly ABI descriptor has nonzero reserved fields",
          false,
          true,
        );
      }
    }
  } finally {
    module._free(pointer);
  }
}

function verifyAnalysisDescriptor(module: GnubgWasmModule): boolean {
  const size = module._bgc_wasm_analysis_descriptor_size;
  const read = module._bgc_wasm_get_analysis_descriptor;
  const analyze = module._bgc_wasm_analyze_checker;
  if (!size && !read && !analyze) return false;
  if (!size || !read || !analyze || size() !== ANALYSIS_DESCRIPTOR_SIZE) {
    throw engineError("version-mismatch", "GNUbg analysis ABI is unavailable or inconsistent", false, true);
  }
  const pointer = module._malloc(ANALYSIS_DESCRIPTOR_SIZE);
  if (!pointer) throw fatalError("Could not allocate the GNUbg analysis descriptor");
  try {
    if (read(pointer, ANALYSIS_DESCRIPTOR_SIZE) !== STATUS_OK) {
      throw engineError("version-mismatch", "Could not read the GNUbg analysis descriptor", false, true);
    }
    const view = currentView(module, pointer, ANALYSIS_DESCRIPTOR_SIZE);
    const expected = [ABI_VERSION, ANALYSIS_DESCRIPTOR_SIZE, ABI_ENDIANNESS_MARKER, 4,
      ANALYSIS_REQUEST_SIZE, ANALYSIS_RESULT_SIZE, ANALYSIS_CANDIDATE_SIZE, 20,
      BEP_ANALYSIS_LIMITS.maxLegalPositions, BEP_ANALYSIS_LIMITS.maxAlternatives,
      BEP_ANALYSIS_LIMITS.maxReturnedCandidates, 0, 0, 0, 0, 0];
    if (expected.some((value, index) => view.getUint32(index * 4, true) !== value)) {
      throw engineError("version-mismatch", "GNUbg analysis ABI layout is unsupported", false, true);
    }
    return true;
  } finally {
    module._free(pointer);
  }
}

function analysisAssetsId(assets: GnubgAssetUrls): string | null {
  const urls = [assets.moduleUrl, assets.wasmUrl, assets.dataUrl].map((url) => new URL(url));
  const identities = urls.map((url) =>
    url.pathname.match(/\/engines\/(sha256-[0-9a-f]{64})\/gnubg-wasm\.(?:mjs|wasm|data)$/)?.[1]);
  return identities[0] && identities.every((id) => id === identities[0]) &&
    urls.every((url) => url.origin === urls[0]!.origin && !url.search && !url.hash)
    ? identities[0] : null;
}

function readAnalysisBoard(view: DataView, offset: number): BepBoard {
  const counts = (at: number) => ({ white: view.getUint8(at), black: view.getUint8(at + 1) });
  return {
    points: Array.from({ length: 24 }, (_, index) => counts(offset + index * 2)),
    bar: counts(offset + 48),
    borneOff: counts(offset + 50),
  };
}

function readAnalysisLocation(view: DataView, offset: number): BepCheckerLocation {
  const kind = view.getUint32(offset, true);
  const point = view.getInt32(offset + 4, true);
  if (kind === 0 && point >= 0 && point < 24) return { kind: "point", point };
  if (point === 0 && kind === 1) return { kind: "bar" };
  if (point === 0 && kind === 2) return { kind: "borne-off" };
  throw fatalError("GNUbg returned an invalid analysis segment location");
}

function readNativeError(
  module: GnubgWasmModule,
  arena: number,
  offset: number,
): string {
  const view = currentView(module, arena, offset + ERROR_SIZE);
  const bytes = new Uint8Array(ERROR_SIZE);
  for (let index = 0; index < ERROR_SIZE; index += 1) {
    bytes[index] = view.getUint8(offset + index);
  }
  const terminator = bytes.indexOf(0);
  if (terminator < 0) {
    throw fatalError("GNUbg returned an unterminated error message");
  }
  try {
    return decoder.decode(bytes.subarray(0, terminator)).trim();
  } catch (cause) {
    throw fatalError("GNUbg returned an invalid UTF-8 error message", cause);
  }
}

function mappedStatusError(
  status: number,
  nativeMessage: string,
): GnubgEngineError {
  const fallback = `GNUbg call failed with status ${status}`;
  const message = nativeMessage || fallback;
  const details = { wasmStatus: status } as const;
  switch (status) {
    case 1:
      return engineError("invalid-request", message, false, false, undefined, details);
    case 2:
      return engineError("invalid-position", message, false, false, undefined, details);
    case 3:
      return engineError("illegal-turn", message, false, false, undefined, details);
    case 4:
      return engineError("not-ready", message, true, true, undefined, details);
    case 5:
      return engineError("asset-load-failed", message, true, true, undefined, details);
    case 6:
      return engineError("internal-error", message, true, false, undefined, details);
    case 7:
      return engineError("unsupported", message, false, false, undefined, details);
    default:
      return engineError("engine-crash", message, true, true, undefined, details);
  }
}

interface SearchPolicy {
  readonly strength: BepStrengthPreset;
  readonly depth: number;
  readonly completed: boolean;
}

function resolveSearchPolicy(
  settings: BepEngineSettings,
  checkerCandidateCount?: number,
): SearchPolicy {
  const { limits } = settings;
  if (limits.maxNodes !== undefined) {
    throw engineError(
      "unsupported",
      "GNUbg cannot enforce a maxNodes search limit",
      false,
      false,
    );
  }
  if (
    limits.memoryMb !== undefined &&
    limits.memoryMb < GNUBG_WASM_MAX_MEMORY_MB
  ) {
    throw engineError(
      "unsupported",
      `GNUbg requires a memoryMb limit of at least ${GNUBG_WASM_MAX_MEMORY_MB}`,
      false,
      false,
    );
  }

  const maximumRequested = settings.strength === "maximum";
  const depthAllowsMaximum =
    limits.maxDepth === undefined || limits.maxDepth >= MAXIMUM_DEPTH;
  const timeAllowsMaximum =
    limits.timeMs === undefined ||
    limits.timeMs >= MAXIMUM_MINIMUM_TIME_MS;
  const candidatesAllowMaximum =
    checkerCandidateCount === undefined ||
    checkerCandidateCount <= MAXIMUM_CHECKER_CANDIDATES;
  const useMaximum =
    maximumRequested &&
    depthAllowsMaximum &&
    timeAllowsMaximum &&
    candidatesAllowMaximum;

  if (maximumRequested && !useMaximum) {
    return { strength: "expert", depth: 0, completed: false };
  }
  return {
    strength: settings.strength,
    depth: useMaximum ? MAXIMUM_DEPTH : 0,
    completed: true,
  };
}

function writeBoard(view: DataView, offset: number, board: BepBoard): void {
  board.points.forEach((point, index) => {
    view.setUint8(offset + index * 2, point.white);
    view.setUint8(offset + index * 2 + 1, point.black);
  });
  view.setUint8(offset + 48, board.bar.white);
  view.setUint8(offset + 49, board.bar.black);
  view.setUint8(offset + 50, board.borneOff.white);
  view.setUint8(offset + 51, board.borneOff.black);
}

function writePosition(view: DataView, offset: number, position: BepPosition): void {
  if (position.rules.variation !== "standard") {
    throw engineError(
      "unsupported",
      `GNUbg does not support variation ${position.rules.variation}`,
      false,
      false,
    );
  }
  writeBoard(view, offset, position.board);
  view.setUint32(offset + 52, PLAYER[position.playerOnRoll], true);
  view.setUint32(offset + 56, position.dice[0] ?? 0, true);
  view.setUint32(offset + 60, position.dice[1] ?? 0, true);
  view.setInt32(offset + 64, position.cube.value, true);
  view.setInt32(
    offset + 68,
    position.cube.owner === null ? -1 : PLAYER[position.cube.owner],
    true,
  );
  view.setUint32(offset + 72, CUBE_STATE[position.cube.state], true);
  view.setInt32(
    offset + 76,
    position.cube.offeredBy === null ? -1 : PLAYER[position.cube.offeredBy],
    true,
  );
  view.setUint32(offset + 80, MATCH_MODE[position.match.mode], true);
  view.setInt32(offset + 84, position.match.length ?? 0, true);
  view.setUint32(offset + 88, position.match.score.white, true);
  view.setUint32(offset + 92, position.match.score.black, true);
  view.setUint32(offset + 96, CRAWFORD[position.match.crawford], true);
  view.setUint32(offset + 100, 0, true);
  view.setUint32(offset + 104, position.rules.jacoby ? 1 : 0, true);
  view.setUint32(offset + 108, position.rules.beavers ? 1 : 0, true);
  view.setUint32(offset + 112, position.rules.raccoons ? 1 : 0, true);
  view.setUint32(offset + 116, position.rules.automaticDoubles, true);
}

function writeLocation(
  view: DataView,
  offset: number,
  location: BepCheckerLocation,
): void {
  view.setUint32(offset, LOCATION[location.kind], true);
  view.setInt32(offset + 4, location.kind === "point" ? location.point : 0, true);
}

type MutableCounts = { white: number; black: number };
type MutableBoard = {
  points: MutableCounts[];
  bar: MutableCounts;
  borneOff: MutableCounts;
};

function cloneBoard(board: BepBoard): MutableBoard {
  return {
    points: board.points.map(({ white, black }) => ({ white, black })),
    bar: { ...board.bar },
    borneOff: { ...board.borneOff },
  };
}

function boardsEqual(left: MutableBoard, right: BepBoard): boolean {
  return left.bar.white === right.bar.white &&
    left.bar.black === right.bar.black &&
    left.borneOff.white === right.borneOff.white &&
    left.borneOff.black === right.borneOff.black &&
    left.points.every(
      (point, index) =>
        point.white === right.points[index]?.white &&
        point.black === right.points[index]?.black,
    );
}

function replayTurn(
  board: BepBoard,
  player: Player,
  steps: BepChooseTurnRequest["legalTurns"][number]["steps"],
): MutableBoard {
  const replayed = cloneBoard(board);
  const opponent: Player = player === "white" ? "black" : "white";
  for (const step of steps) {
    const source = step.from.kind === "point"
      ? replayed.points[step.from.point]
      : step.from.kind === "bar"
        ? replayed.bar
        : undefined;
    if (!source || source[player] < 1) {
      throw engineError("illegal-turn", "A legal turn has no checker at its source", false, false);
    }
    source[player] -= 1;
    if (step.to.kind === "point") {
      const destination = replayed.points[step.to.point];
      if (!destination) {
        throw engineError("illegal-turn", "A legal turn has an invalid destination", false, false);
      }
      if (step.hit) {
        if (destination[opponent] !== 1) {
          throw engineError("illegal-turn", "A legal turn has an inconsistent hit flag", false, false);
        }
        destination[opponent] = 0;
        replayed.bar[opponent] += 1;
      } else if (destination[opponent] !== 0) {
        throw engineError("illegal-turn", "A legal turn lands on an occupied point", false, false);
      }
      destination[player] += 1;
    } else if (step.to.kind === "borne-off") {
      replayed.borneOff[player] += 1;
    } else {
      throw engineError("illegal-turn", "A legal turn moves a checker to the bar", false, false);
    }
  }
  return replayed;
}

function verifyResultingBoards(request: BepChooseTurnRequest): void {
  for (const turn of request.legalTurns) {
    if (
      turn.resultingBoard &&
      !boardsEqual(
        replayTurn(request.position.board, request.enginePlayer, turn.steps),
        turn.resultingBoard,
      )
    ) {
      throw engineError(
        "illegal-turn",
        `Legal turn ${turn.id} does not produce its declared resulting board`,
        false,
        false,
      );
    }
  }
}

function elapsedSince(startedAt: number): number {
  return Number.isFinite(startedAt)
    ? Math.max(0, performance.now() - startedAt)
    : 0;
}

function cleanupModule(module: GnubgWasmModule, arena: number): void {
  try {
    module._bgc_wasm_dispose();
  } catch {
    // Terminating the Worker releases an already-aborted module.
  }
  if (arena) {
    try {
      module._bgc_wasm_free(arena);
    } catch {
      // Terminating the Worker releases an already-aborted module.
    }
  }
}

async function defaultBearoffFetcher(
  url: string,
  options?: GnubgBearoffFetchOptions,
): Promise<Uint8Array> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BEAROFF_FILE_BYTES;
  const response = await fetch(url, {
    mode: "cors",
    credentials: "omit",
    signal: options?.signal,
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} while downloading bearoff database`);
  }
  const declaredLength = response.headers?.get("content-length");
  if (declaredLength !== null && declaredLength !== undefined) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await response.body?.cancel?.().catch(() => undefined);
      throw new Error(
        `Bearoff database response exceeded maximum size (${parsedLength} > ${maxBytes} bytes)`,
      );
    }
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new Error(
        `Bearoff database response exceeded maximum size (${buffer.byteLength} > ${maxBytes} bytes)`,
      );
    }
    return new Uint8Array(buffer);
  }
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(
          `Bearoff database response exceeded maximum size (${totalBytes} > ${maxBytes} bytes)`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Pure-JS FIPS 180-4 SHA-256 fallback for opaque-origin sandboxed Blob Workers
 * where `crypto.subtle` is unavailable (`isSecureContext === false`).
 */
export function sha256HexFallback(bytes: Uint8Array): string {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  const compress = (block: Uint8Array, offset: number): void => {
    for (let i = 0; i < 16; i += 1) {
      const at = offset + i * 4;
      w[i] =
        ((block[at]! << 24) |
          (block[at + 1]! << 16) |
          (block[at + 2]! << 8) |
          block[at + 3]!) >>>
        0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^
        ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^
        (w[i - 15]! >>> 3);
      const s1 =
        ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^
        ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^
        (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  };

  const fullLength = bytes.byteLength & ~63;
  for (let offset = 0; offset < fullLength; offset += 64) {
    compress(bytes, offset);
  }

  const remaining = bytes.byteLength - fullLength;
  const tailBlockCount = remaining >= 56 ? 2 : 1;
  const tail = new Uint8Array(tailBlockCount * 64);
  if (remaining > 0) {
    tail.set(bytes.subarray(fullLength), 0);
  }
  tail[remaining] = 0x80;
  const bitLenHi = Math.floor(bytes.byteLength / 0x20000000);
  const bitLenLo = (bytes.byteLength << 3) >>> 0;
  const lenView = new DataView(tail.buffer);
  lenView.setUint32(tail.byteLength - 8, bitLenHi, false);
  lenView.setUint32(tail.byteLength - 4, bitLenLo, false);
  for (let offset = 0; offset < tail.byteLength; offset += 64) {
    compress(tail, offset);
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (typeof subtle?.digest === "function") {
    const input =
      bytes.buffer instanceof ArrayBuffer &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.slice().buffer;
    const digest = await subtle.digest("SHA-256", input);
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  }
  return sha256HexFallback(bytes);
}

function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

function normalizeBearoffAssets(
  bearoff: GnubgBearoffAssetUrls | undefined,
): GnubgBearoffAssetUrls | undefined {
  if (!bearoff) {
    return undefined;
  }
  try {
    assertAbsoluteAssetUrl(bearoff.oneSidedUrl, "GNUbg one-sided bearoff URL");
    assertAbsoluteAssetUrl(bearoff.twoSidedUrl, "GNUbg two-sided bearoff URL");
  } catch {
    return undefined;
  }
  if (
    !isSha256(bearoff.oneSidedSha256) ||
    !isSha256(bearoff.twoSidedSha256) ||
    !Number.isSafeInteger(bearoff.approximateDownloadBytes) ||
    bearoff.approximateDownloadBytes <= 0 ||
    (bearoff.approximateTransferBytes !== undefined &&
      (!Number.isSafeInteger(bearoff.approximateTransferBytes) ||
        bearoff.approximateTransferBytes <= 0))
  ) {
    return undefined;
  }
  return bearoff;
}

export class GnubgEngine {
  private arena: number;
  private disposed = false;
  private terminal = false;
  private bearoffLoaded = false;

  private constructor(
    private readonly module: GnubgWasmModule,
    arena: number,
    private readonly assetsId: string | null,
    private readonly analysisAvailable: boolean,
    private readonly bearoffAssets: GnubgBearoffAssetUrls | undefined,
    private readonly bearoffFetcher: GnubgBearoffFetcher,
  ) {
    this.arena = arena;
  }

  public static async create(
    assets: GnubgAssetUrls,
    factoryLoader: GnubgModuleFactoryLoader = defaultFactoryLoader,
    bearoffFetcher: GnubgBearoffFetcher = defaultBearoffFetcher,
  ): Promise<GnubgEngine> {
    assertAbsoluteAssetUrl(assets.moduleUrl, "GNUbg module URL");
    assertAbsoluteAssetUrl(assets.wasmUrl, "GNUbg WebAssembly URL");
    assertAbsoluteAssetUrl(assets.dataUrl, "GNUbg data URL");
    // Malformed optional bearoff metadata disables the optional DB feature
    // without breaking core gameplay or heuristic analysis startup.
    const bearoffAssets = normalizeBearoffAssets(assets.bearoff);

    let factory: GnubgModuleFactory;
    try {
      factory = await factoryLoader(assets.moduleUrl);
    } catch (cause) {
      if (cause instanceof GnubgEngineError) {
        throw cause;
      }
      throw assetError("Could not load the GNUbg module factory", cause);
    }

    let module: GnubgWasmModule;
    try {
      module = await factory({
        locateFile: (file) => {
          if (file === "gnubg-wasm.wasm") {
            return assets.wasmUrl;
          }
          if (file === "gnubg-wasm.data") {
            return assets.dataUrl;
          }
          throw new Error(`Unexpected GNUbg asset requested: ${file}`);
        },
      });
    } catch (cause) {
      throw assetError("Could not instantiate the GNUbg WebAssembly module", cause);
    }

    let arena = 0;
    try {
      verifyDescriptor(module);
      const analysisAvailable = verifyAnalysisDescriptor(module);
      arena = module._bgc_wasm_alloc(ARENA_SIZE);
      if (!arena) {
        throw fatalError("Could not allocate the GNUbg request arena");
      }
      const engine = new GnubgEngine(
        module,
        arena,
        analysisAssetsId(assets),
        analysisAvailable,
        bearoffAssets,
        bearoffFetcher,
      );
      engine.initialize();
      return engine;
    } catch (cause) {
      cleanupModule(module, arena);
      if (cause instanceof GnubgEngineError) {
        throw cause;
      }
      throw fatalError("GNUbg initialization crashed", cause);
    }
  }

  private canLoadBearoff(): boolean {
    return Boolean(
      this.analysisAvailable &&
      this.assetsId &&
      this.bearoffAssets &&
      this.module._bgc_wasm_load_bearoff &&
      this.module.FS,
    );
  }

  private currentMetadata(): BepEngineMetadata {
    const runtime = {
      ...GNUBG_ENGINE_METADATA.runtime,
      wasmMemoryBytes: this.module.HEAPU8.byteLength,
      wasmMemoryLimitBytes: GNUBG_WASM_MAX_MEMORY_MB * 1024 * 1024,
    };
    if (this.analysisAvailable && this.assetsId) {
      const bearoffReady = this.canLoadBearoff() && this.bearoffAssets;
      return {
        ...GNUBG_ENGINE_METADATA,
        runtime,
        capabilities: {
          ...GNUBG_ENGINE_METADATA.capabilities,
          analysis: {
            ...GNUBG_ENGINE_METADATA.capabilities.analysis!,
            methods: bearoffReady
              ? ["analyze-checker", "analyze-cube", "load-bearoff"]
              : ["analyze-checker", "analyze-cube"],
            quickProvenance: this.quickProvenance(),
            deepProvenance: this.deepProvenance(),
            ...(bearoffReady
              ? {
                  bearoffDatabases: {
                    id: BEAROFF_DATABASE_ID,
                    loaded: this.bearoffLoaded,
                    approximateDownloadBytes:
                      bearoffReady.approximateDownloadBytes,
                    ...(bearoffReady.approximateTransferBytes !== undefined
                      ? {
                          approximateTransferBytes:
                            bearoffReady.approximateTransferBytes,
                        }
                      : {}),
                    oneSidedSha256: bearoffReady.oneSidedSha256,
                    twoSidedSha256: bearoffReady.twoSidedSha256,
                  },
                }
              : {}),
          },
        },
      };
    }
    const capabilities = { ...GNUBG_ENGINE_METADATA.capabilities };
    delete capabilities.analysis;
    return { ...GNUBG_ENGINE_METADATA, runtime, capabilities };
  }

  public hello(request: BepHelloRequest): BepHelloResult {
    this.assertUsable();
    if (!request.supportedProtocolVersions.includes(BEP_VERSION)) {
      throw engineError("unsupported", "BEP v1 is not supported by the host", false, false);
    }
    return {
      selectedProtocolVersion: BEP_VERSION,
      metadata: this.currentMetadata(),
    };
  }

  public async loadBearoff(
    request: BepLoadBearoffRequest,
    startedAt = performance.now(),
    signal?: AbortSignal,
  ): Promise<BepLoadBearoffResult> {
    this.assertUsable();
    if (!isBepLoadBearoffRequest(request)) {
      throw engineError(
        "invalid-request",
        "Bearoff database request is malformed",
        false,
        false,
      );
    }
    if (!this.canLoadBearoff() || !this.bearoffAssets) {
      throw engineError(
        "unsupported",
        "This GNUbg capsule does not provide optional bearoff databases",
        false,
        false,
      );
    }
    if (this.bearoffLoaded) {
      return {
        schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
        database: request.database,
        loaded: true,
        elapsedMs: elapsedSince(startedAt),
        metadata: this.currentMetadata(),
      };
    }

    const {
      oneSidedUrl,
      twoSidedUrl,
      oneSidedSha256,
      twoSidedSha256,
      approximateDownloadBytes,
    } = this.bearoffAssets;
    let oneSidedBytes: Uint8Array;
    let twoSidedBytes: Uint8Array;
    const localAbort = new AbortController();
    const onExternalAbort = () => localAbort.abort();
    if (signal) {
      if (signal.aborted) {
        localAbort.abort();
      } else {
        signal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }
    const fetchOptions: GnubgBearoffFetchOptions = {
      signal: localAbort.signal,
      maxBytes: Math.max(
        DEFAULT_MAX_BEAROFF_FILE_BYTES,
        approximateDownloadBytes,
      ),
    };
    try {
      [oneSidedBytes, twoSidedBytes] = await Promise.all([
        this.bearoffFetcher(oneSidedUrl, fetchOptions).catch((err) => {
          localAbort.abort();
          throw err;
        }),
        this.bearoffFetcher(twoSidedUrl, fetchOptions).catch((err) => {
          localAbort.abort();
          throw err;
        }),
      ]);
    } catch (cause) {
      if (signal?.aborted) {
        throw engineError(
          "timeout",
          "Downloading GNUbg bearoff databases timed out",
          true,
          false,
          cause,
        );
      }
      const detail =
        cause instanceof Error ? cause.message.replace(/\s+/gu, " ").trim().slice(0, 120) : "";
      throw engineError(
        "asset-load-failed",
        detail
          ? `Could not download GNUbg bearoff databases: ${detail}`
          : "Could not download GNUbg bearoff databases",
        true,
        false,
        cause,
      );
    } finally {
      signal?.removeEventListener("abort", onExternalAbort);
    }
    this.assertUsable();
    if (signal?.aborted) {
      throw engineError(
        "timeout",
        "Downloading GNUbg bearoff databases timed out",
        true,
        false,
      );
    }
    const [actualOneSidedSha256, actualTwoSidedSha256] = await Promise.all([
      sha256Hex(oneSidedBytes),
      sha256Hex(twoSidedBytes),
    ]);
    this.assertUsable();
    if (signal?.aborted) {
      throw engineError(
        "timeout",
        "Downloading GNUbg bearoff databases timed out",
        true,
        false,
      );
    }
    if (
      actualOneSidedSha256 !== oneSidedSha256 ||
      actualTwoSidedSha256 !== twoSidedSha256
    ) {
      throw engineError(
        "asset-load-failed",
        "Downloaded GNUbg bearoff database failed integrity verification",
        true,
        false,
      );
    }

    const fs = this.module.FS!;
    const loadNative = this.module._bgc_wasm_load_bearoff!;
    let wroteOneSided = false;
    let wroteTwoSided = false;
    try {
      fs.writeFile(BEAROFF_ONE_SIDED_PATH, oneSidedBytes);
      wroteOneSided = true;
      fs.writeFile(BEAROFF_TWO_SIDED_PATH, twoSidedBytes);
      wroteTwoSided = true;

      const osPath = encoder.encode(BEAROFF_ONE_SIDED_PATH);
      const tsPath = encoder.encode(BEAROFF_TWO_SIDED_PATH);
      const tsOffset = INIT_WEIGHTS_OFFSET + osPath.length;
      const usedSize = tsOffset + tsPath.length;
      const before = currentView(this.module, this.arena, usedSize);
      new Uint8Array(before.buffer, before.byteOffset, usedSize).fill(0);
      before.setUint32(0, ABI_VERSION, true);
      before.setUint32(4, INIT_REQUEST_SIZE, true);
      before.setUint32(8, INIT_WEIGHTS_OFFSET, true);
      before.setUint32(12, osPath.length, true);
      before.setUint32(16, tsOffset, true);
      before.setUint32(20, tsPath.length, true);
      new Uint8Array(
        before.buffer,
        before.byteOffset + INIT_WEIGHTS_OFFSET,
        osPath.length,
      ).set(osPath);
      new Uint8Array(
        before.buffer,
        before.byteOffset + tsOffset,
        tsPath.length,
      ).set(tsPath);

      let status: number;
      try {
        status = loadNative(this.arena, usedSize, 0, INIT_ERROR_OFFSET);
      } catch (cause) {
        this.terminal = true;
        throw fatalError("GNUbg bearoff loading crashed", cause);
      }
      const nativeMessage = readNativeError(
        this.module,
        this.arena,
        INIT_ERROR_OFFSET,
      );
      if (status !== STATUS_OK) {
        throw engineError(
          "asset-load-failed",
          nativeMessage || "GNUbg rejected the bearoff database files",
          true,
          false,
        );
      }
    } finally {
      // BO_IN_MEMORY copied both files into WASM heap; unlink MEMFS copies immediately.
      if (wroteOneSided) {
        try {
          fs.unlink(BEAROFF_ONE_SIDED_PATH);
        } catch {
          // Ignore cleanup errors if the module already aborted.
        }
      }
      if (wroteTwoSided) {
        try {
          fs.unlink(BEAROFF_TWO_SIDED_PATH);
        } catch {
          // Ignore cleanup errors if the module already aborted.
        }
      }
    }

    this.bearoffLoaded = true;
    return {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      database: request.database,
      loaded: true,
      elapsedMs: elapsedSince(startedAt),
      metadata: this.currentMetadata(),
    };
  }

  public chooseTurn(
    request: BepChooseTurnRequest,
    startedAt = performance.now(),
  ): BepChooseTurnResult {
    this.assertUsable();
    const count = request.legalTurns.length;
    if (count < 1 || count > BEP_RUNTIME_LIMITS.maxLegalTurns) {
      throw engineError("invalid-request", "Checker candidate count is outside the BEP limit", false, false);
    }
    const search = resolveSearchPolicy(request.settings, count);
    verifyResultingBoards(request);
    const candidatesOffset = CHOOSE_REQUEST_SIZE;
    const scoresOffset = candidatesOffset + count * CANDIDATE_SIZE;
    const resultOffset = scoresOffset + count * SCORE_SIZE;
    const errorOffset = resultOffset + CHOOSE_RESULT_SIZE;
    const usedSize = errorOffset + ERROR_SIZE;
    if (usedSize > ARENA_SIZE) {
      throw engineError("invalid-request", "Checker request exceeds the GNUbg arena", false, false);
    }

    const before = currentView(this.module, this.arena, usedSize);
    new Uint8Array(before.buffer, before.byteOffset, usedSize).fill(0);
    before.setUint32(0, ABI_VERSION, true);
    before.setUint32(4, CHOOSE_REQUEST_SIZE, true);
    writePosition(before, 8, request.position);
    before.setUint32(128, candidatesOffset, true);
    before.setUint32(132, count, true);
    before.setUint32(136, scoresOffset, true);
    before.setUint32(140, count, true);
    before.setUint32(144, STRENGTH[search.strength], true);
    request.legalTurns.forEach((turn, candidateIndex) => {
      const candidateOffset = candidatesOffset + candidateIndex * CANDIDATE_SIZE;
      before.setUint32(candidateOffset, turn.steps.length, true);
      turn.steps.forEach((step, stepIndex) => {
        const stepOffset = candidateOffset + 8 + stepIndex * 24;
        writeLocation(before, stepOffset, step.from);
        writeLocation(before, stepOffset + 8, step.to);
        before.setUint32(stepOffset + 16, step.die, true);
        before.setUint32(stepOffset + 20, step.hit ? 1 : 0, true);
      });
    });

    let status: number;
    try {
      status = this.module._bgc_wasm_choose_turn(
        this.arena,
        usedSize,
        0,
        resultOffset,
        errorOffset,
      );
    } catch (cause) {
      this.terminal = true;
      throw fatalError("GNUbg checker evaluation crashed", cause);
    }
    const nativeMessage = readNativeError(this.module, this.arena, errorOffset);
    if (status !== STATUS_OK) {
      const error = mappedStatusError(status, nativeMessage);
      this.terminal ||= error.fatal;
      throw error;
    }

    const after = currentView(this.module, this.arena, usedSize);
    this.verifyHeader(after, resultOffset, CHOOSE_RESULT_SIZE, "checker result");
    const selectedIndex = after.getUint32(resultOffset + 8, true);
    const scoreCount = after.getUint32(resultOffset + 12, true);
    if (selectedIndex >= count || scoreCount !== count) {
      this.failIntegrity("GNUbg returned invalid checker result indices");
    }
    this.verifyZeroWords(after, resultOffset + 16, 4, "checker result");
    const scores = request.legalTurns.map((turn, index) => {
      const offset = scoresOffset + index * SCORE_SIZE;
      const score = after.getFloat32(offset, true);
      const cubeless = after.getFloat32(offset + 4, true);
      if (!Number.isFinite(score) || !Number.isFinite(cubeless)) {
        this.failIntegrity("GNUbg returned a non-finite checker score");
      }
      return { index, turnId: turn.id, score, cubeless };
    });
    const ranked = [...scores].sort(
      (left, right) =>
        right.score - left.score ||
        right.cubeless - left.cubeless ||
        left.index - right.index,
    );
    if (ranked[0]?.index !== selectedIndex) {
      this.failIntegrity("GNUbg checker selection disagrees with its scores");
    }
    const rankingLimit = Math.min(
      count,
      request.settings.limits.candidateLimit ?? count,
    );
    return {
      positionRevision: request.position.revision,
      chosenTurnId: request.legalTurns[selectedIndex]?.id ?? "",
      rankedTurns: ranked.slice(0, rankingLimit).map((entry, index) => ({
        turnId: entry.turnId,
        rank: index + 1,
        score: entry.score,
      })),
      stats: {
        elapsedMs: elapsedSince(startedAt),
        depth: search.depth,
        completed: search.completed,
      },
    };
  }

  public analyzeChecker(
    request: BepAnalyzeCheckerRequest,
    startedAt = performance.now(),
  ): BepAnalyzeCheckerResult {
    this.assertUsable();
    if (!this.analysisAvailable || !this.assetsId || !this.module._bgc_wasm_analyze_checker) {
      throw engineError("unsupported", "This GNUbg build does not support identified checker analysis", false, false);
    }
    if (!isBepAnalyzeCheckerRequest(request)) {
      throw engineError("invalid-request", "Checker analysis request is malformed", false, false);
    }
    const deep = request.profile === "deep-2ply-v1";
    const candidatesOffset = ANALYSIS_REQUEST_SIZE;
    const capacity = request.maxAlternatives + 1;
    const resultOffset = candidatesOffset + capacity * ANALYSIS_CANDIDATE_SIZE;
    const errorOffset = resultOffset + ANALYSIS_RESULT_SIZE;
    const usedSize = errorOffset + ERROR_SIZE;
    const before = currentView(this.module, this.arena, usedSize);
    new Uint8Array(before.buffer, before.byteOffset, usedSize).fill(0);
    before.setUint32(0, ABI_VERSION, true);
    before.setUint32(4, ANALYSIS_REQUEST_SIZE, true);
    writePosition(before, 8, request.position);
    before.setUint32(128, request.playedTurn.steps.length, true);
    request.playedTurn.steps.forEach((step, index) => {
      const offset = 136 + index * 24;
      writeLocation(before, offset, step.from);
      writeLocation(before, offset + 8, step.to);
      before.setUint32(offset + 16, step.die, true);
      before.setUint32(offset + 20, step.hit ? 1 : 0, true);
    });
    writeBoard(before, 232, request.expectedResultingBoard);
    before.setUint32(284, deep ? 2 : 1, true);
    before.setUint32(288, request.maxAlternatives, true);
    before.setUint32(292, candidatesOffset, true);
    before.setUint32(296, capacity, true);

    let status: number;
    try {
      status = this.module._bgc_wasm_analyze_checker(this.arena, usedSize, 0, resultOffset, errorOffset);
    } catch (cause) {
      this.terminal = true;
      throw fatalError("GNUbg checker analysis crashed", cause);
    }
    const nativeMessage = readNativeError(this.module, this.arena, errorOffset);
    if (status !== STATUS_OK) {
      const error = mappedStatusError(status, nativeMessage);
      this.terminal ||= error.fatal;
      throw error;
    }
    const after = currentView(this.module, this.arena, usedSize);
    this.verifyHeader(after, resultOffset, ANALYSIS_RESULT_SIZE, "analysis result");
    const count = after.getUint32(resultOffset + 8, true);
    const playedIndex = after.getUint32(resultOffset + 12, true);
    const forced = after.getUint32(resultOffset + 24, true);
    const noPlay = after.getUint32(resultOffset + 28, true);
    if (count < 1 || count > capacity || playedIndex >= count || forced > 1 || noPlay > 1 ||
      after.getUint32(resultOffset + 36, true) !== (deep ? 2 : 0) ||
      after.getUint32(resultOffset + 40, true) !== 1 ||
      after.getUint32(resultOffset + 44, true) !== 1 ||
      after.getFloat32(resultOffset + 48, true) !== 0 ||
      after.getUint32(resultOffset + 52, true) !== (deep ? 1 : 0) ||
      after.getUint32(resultOffset + 56, true) !== (deep ? 2 : 1) ||
      after.getUint32(resultOffset + 60, true) !== 0) {
      this.failIntegrity("GNUbg returned invalid analysis settings or indices");
    }
    const candidates: BepAnalysisCandidate[] = Array.from({ length: count }, (_, index) => {
      const offset = candidatesOffset + index * ANALYSIS_CANDIDATE_SIZE;
      const resultingBoard = readAnalysisBoard(after, offset);
      const segmentCount = after.getUint32(offset + 52, true);
      const tied = after.getUint32(offset + 144, true);
      if (segmentCount > 4 || tied > 1 || after.getUint32(offset + 148, true) !== 0) {
        this.failIntegrity("GNUbg returned an invalid analysis candidate");
      }
      this.verifyZeroWords(after, offset + 56 + segmentCount * 20, (4 - segmentCount) * 5, "unused segments");
      return {
        id: bepAnalysisCandidateId(resultingBoard),
        resultingBoard,
        segments: Array.from({ length: segmentCount }, (_, segmentIndex) => {
          const at = offset + 56 + segmentIndex * 20;
          const hit = after.getUint32(at + 16, true);
          if (hit > 1) this.failIntegrity("GNUbg returned an invalid analysis hit flag");
          return { from: readAnalysisLocation(after, at), to: readAnalysisLocation(after, at + 8), hit: hit === 1 };
        }),
        equity: after.getFloat32(offset + 136, true),
        rank: after.getUint32(offset + 140, true),
        tiedWithBest: tied === 1,
      };
    });
    const provenance = deep ? this.deepProvenance() : this.quickProvenance();
    const result: BepAnalyzeCheckerResult = {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      positionRevision: request.position.revision,
      actor: request.actor,
      playedLegal: true,
      playedCandidateId: candidates[playedIndex]!.id,
      bestCandidateId: candidates[0]!.id,
      candidates,
      legalPositionCount: after.getUint32(resultOffset + 16, true),
      evaluatedPositionCount: after.getUint32(resultOffset + 20, true),
      forced: forced === 1,
      noPlay: noPlay === 1,
      equityLoss: after.getFloat32(resultOffset + 32, true),
      elapsedMs: elapsedSince(startedAt),
      provenance,
    };
    if (!bepCheckerAnalysisMatchesRequest(request, result)) {
      this.failIntegrity("GNUbg returned inconsistent or uncorrelated checker analysis");
    }
    return result;
  }

  private bearoffProvenance(): BepBearoffProvenance {
    return this.bearoffLoaded ? BEAROFF_DATABASE_ID : BEAROFF_HEURISTIC_ID;
  }

  private quickProvenance(): BepAnalysisProvenance {
    if (!this.assetsId) throw new Error("GNUbg analysis assets are unavailable");
    return {
      engineId: GNUBG_ENGINE_METADATA.engineId,
      engineVersion: GNUBG_ENGINE_METADATA.version,
      buildId: GNUBG_ENGINE_METADATA.buildId,
      assetsId: this.assetsId,
      weightsSha256: "d03c629d8b916236ce6eee05d891986830ec943fce6febd4e5b6725b284c66ee",
      matchEquityTableId: "Kazaross-XG2",
      matchEquitySha256: "7a232b171744b8db34306d11cff79a5974541328bb033b6bf16c012e8f7a3cc3",
      bearoff: this.bearoffProvenance(),
      requestedProfile: "quick-0ply-v1",
      effectiveProfile: "quick-0ply-v1",
      depth: 0,
      cubeful: true,
      deterministic: true,
      noise: 0,
      pruning: false,
      filterPolicy: "all-unique-root-positions-v1",
      completion: "complete",
    };
  }

  private deepProvenance(): BepAnalysisProvenance {
    return {
      ...this.quickProvenance(),
      requestedProfile: "deep-2ply-v1", effectiveProfile: "deep-2ply-v1",
      depth: 2, pruning: true,
      filterPolicy: "quick-top2-window160-max8-plus-played-v1",
    };
  }

  public analyzeCube(request: BepAnalyzeCubeRequest, startedAt = performance.now()): BepAnalyzeCubeResult {
    this.assertUsable();
    if (!this.analysisAvailable || !this.assetsId)
      throw engineError("unsupported", "Identified GNUbg analysis is unavailable", false, false);
    if (!isBepAnalyzeCubeRequest(request))
      throw engineError("invalid-request", "Cube analysis request is malformed", false, false);
    if (request.position.rules.jacoby ||
      request.position.rules.beavers || request.position.rules.raccoons || request.position.rules.automaticDoubles !== 0)
      throw engineError("unsupported", "Cube analysis supports standard rules only", false, false);
    const deep = request.profile === "deep-2ply-v1";
    // Fixed native contexts: Quick {TRUE,0,FALSE,TRUE,0}, Deeper {TRUE,2,TRUE,TRUE,0}.
    // Reuse ABI v1's native FindCubeDecision output; no layouts or gameplay contracts change.
    const response = request.role === "response";
    const native = this.evaluateCube({
      position: { ...request.position, phase: response ? "cube-response" : "before-roll",
        cube: { ...request.position.cube, state: response ? "offered" : request.position.cube.state,
          offeredBy: response ? request.position.playerOnRoll : null } },
      phase: response ? "respond-to-offer" : "consider-offer",
      enginePlayer: request.actor,
      legalDecisions: response ? ["take", "pass"] : ["no-double", "double", "too-good"],
      settings: { strength: deep ? "maximum" : "expert", limits: { timeMs: request.timeMs, maxDepth: deep ? 2 : 0 }, randomization: { mode: "deterministic", seed: request.profile, variability: 0 } },
    }, startedAt, { strength: deep ? "maximum" : "expert", depth: deep ? 2 : 0, completed: true });
    if (!native.evaluated)
      throw engineError("unsupported", "GNUbg did not evaluate this unavailable or dead cube", false, false);
    const offered = Math.min(native.take, native.pass);
    const recorded = request.recordedAction === "no-double" ? native.noDouble :
      request.recordedAction === "double" ? offered : request.recordedAction === "take" ? native.take : native.pass;
    const result: BepAnalyzeCubeResult = {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      positionRevision: request.position.revision, actor: request.actor, role: request.role,
      availableActions: response ? ["take", "pass"] : ["no-double", "double"],
      recommendedAction: response ? (native.take <= native.pass ? "take" : "pass") :
        (native.noDouble >= offered ? "no-double" : "double"),
      equityPerspective: request.position.playerOnRoll, referenceCube: request.position.cube.value,
      tooGood: !response && native.result.decision === "too-good",
      noDoubleEquity: native.noDouble, doubleTakeEquity: native.take, doublePassEquity: native.pass,
      recordedActionEquity: recorded,
      equityLoss: response ? recorded - offered : Math.max(native.noDouble, offered) - recorded,
      elapsedMs: elapsedSince(startedAt), provenance: deep ? this.deepProvenance() : this.quickProvenance(),
    };
    if (!bepCubeAnalysisMatchesRequest(request, result))
      this.failIntegrity("GNUbg returned inconsistent cube analysis");
    return result;
  }

  public decideCube(request: BepCubeDecisionRequest, startedAt = performance.now()): BepCubeDecisionResult {
    return this.evaluateCube(request, startedAt).result;
  }

  private evaluateCube(
    request: BepCubeDecisionRequest,
    startedAt = performance.now(),
    analysisSearch?: SearchPolicy,
  ): { result: BepCubeDecisionResult; evaluated: boolean; noDouble: number; take: number; pass: number } {
    this.assertUsable();
    const count = request.legalDecisions.length;
    if (count < 1 || count > 6) {
      throw engineError("invalid-request", "Cube action count is outside the ABI limit", false, false);
    }
    // Analysis never adapts depth to gameplay budgets or strength presets.
    const search = analysisSearch ?? resolveSearchPolicy(request.settings);
    const resultOffset = CUBE_REQUEST_SIZE;
    const errorOffset = resultOffset + CUBE_RESULT_SIZE;
    const usedSize = errorOffset + ERROR_SIZE;
    const before = currentView(this.module, this.arena, usedSize);
    new Uint8Array(before.buffer, before.byteOffset, usedSize).fill(0);
    before.setUint32(0, ABI_VERSION, true);
    before.setUint32(4, CUBE_REQUEST_SIZE, true);
    writePosition(before, 8, request.position);
    before.setUint32(128, request.phase === "consider-offer" ? 0 : 1, true);
    before.setUint32(132, PLAYER[request.enginePlayer], true);
    before.setUint32(136, count, true);
    request.legalDecisions.forEach((decision, index) => {
      before.setUint32(140 + index * 4, CUBE_ACTION[decision], true);
    });
    before.setUint32(164, STRENGTH[search.strength], true);

    let status: number;
    try {
      status = this.module._bgc_wasm_decide_cube(
        this.arena,
        usedSize,
        0,
        resultOffset,
        errorOffset,
      );
    } catch (cause) {
      this.terminal = true;
      throw fatalError("GNUbg cube evaluation crashed", cause);
    }
    const nativeMessage = readNativeError(this.module, this.arena, errorOffset);
    if (status !== STATUS_OK) {
      const error = mappedStatusError(status, nativeMessage);
      this.terminal ||= error.fatal;
      throw error;
    }

    const after = currentView(this.module, this.arena, usedSize);
    this.verifyHeader(after, resultOffset, CUBE_RESULT_SIZE, "cube result");
    const decision = after.getUint32(resultOffset + 8, true);
    const selectedIndex = after.getUint32(resultOffset + 12, true);
    const evaluated = after.getUint32(resultOffset + 16, true);
    if (
      selectedIndex >= count ||
      decision !== CUBE_ACTION[request.legalDecisions[selectedIndex] as BepCubeDecision] ||
      (evaluated !== 0 && evaluated !== 1) ||
      after.getUint32(resultOffset + 20, true) !== 0
    ) {
      this.failIntegrity("GNUbg returned an invalid cube result");
    }
    for (let offset = 24; offset <= 40; offset += 4) {
      const equity = after.getFloat32(resultOffset + offset, true);
      if ((evaluated === 1 && !Number.isFinite(equity)) || (evaluated === 0 && equity !== 0)) {
        this.failIntegrity("GNUbg returned invalid cube equities");
      }
    }
    this.verifyZeroWords(after, resultOffset + 44, 5, "cube result");
    return {
      evaluated: evaluated === 1,
      noDouble: after.getFloat32(resultOffset + 32, true),
      take: after.getFloat32(resultOffset + 36, true),
      pass: after.getFloat32(resultOffset + 40, true),
      result: {
        positionRevision: request.position.revision,
        decision: request.legalDecisions[selectedIndex] as BepCubeDecision,
        stats: { elapsedMs: elapsedSince(startedAt), depth: search.depth, completed: search.completed },
      },
    };
  }

  public reset(): void {
    this.assertUsable();
    const before = currentView(this.module, this.arena, ERROR_SIZE);
    new Uint8Array(before.buffer, before.byteOffset, ERROR_SIZE).fill(0);
    let status: number;
    try {
      status = this.module._bgc_wasm_reset(this.arena, ERROR_SIZE, 0);
    } catch (cause) {
      this.terminal = true;
      throw fatalError("GNUbg reset crashed", cause);
    }
    const nativeMessage = readNativeError(this.module, this.arena, 0);
    if (status !== STATUS_OK) {
      const error = mappedStatusError(status, nativeMessage);
      this.terminal ||= error.fatal;
      throw error;
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    cleanupModule(this.module, this.arena);
    this.arena = 0;
  }

  private initialize(): void {
    const weights = encoder.encode(WEIGHTS_PATH);
    const equity = encoder.encode(MATCH_EQUITY_PATH);
    const equityOffset = INIT_WEIGHTS_OFFSET + weights.length;
    const usedSize = equityOffset + equity.length;
    const before = currentView(this.module, this.arena, usedSize);
    new Uint8Array(before.buffer, before.byteOffset, usedSize).fill(0);
    before.setUint32(0, ABI_VERSION, true);
    before.setUint32(4, INIT_REQUEST_SIZE, true);
    before.setUint32(8, INIT_WEIGHTS_OFFSET, true);
    before.setUint32(12, weights.length, true);
    before.setUint32(16, equityOffset, true);
    before.setUint32(20, equity.length, true);
    new Uint8Array(before.buffer, before.byteOffset + INIT_WEIGHTS_OFFSET, weights.length).set(weights);
    new Uint8Array(before.buffer, before.byteOffset + equityOffset, equity.length).set(equity);
    let status: number;
    try {
      status = this.module._bgc_wasm_init(
        this.arena,
        usedSize,
        0,
        INIT_ERROR_OFFSET,
      );
    } catch (cause) {
      throw fatalError("GNUbg initialization crashed", cause);
    }
    const nativeMessage = readNativeError(this.module, this.arena, INIT_ERROR_OFFSET);
    if (status !== STATUS_OK) {
      throw mappedStatusError(status, nativeMessage);
    }
  }

  private assertUsable(): void {
    if (this.disposed) {
      throw engineError("disposed", "GNUbg engine is disposed", false, true);
    }
    if (this.terminal) {
      throw fatalError("GNUbg engine requires a fresh Worker");
    }
  }

  private verifyHeader(
    view: DataView,
    offset: number,
    size: number,
    label: string,
  ): void {
    if (
      view.getUint32(offset, true) !== ABI_VERSION ||
      view.getUint32(offset + 4, true) !== size
    ) {
      this.failIntegrity(`GNUbg returned an invalid ${label} header`);
    }
  }

  private verifyZeroWords(
    view: DataView,
    offset: number,
    count: number,
    label: string,
  ): void {
    for (let index = 0; index < count; index += 1) {
      if (view.getUint32(offset + index * 4, true) !== 0) {
        this.failIntegrity(`GNUbg returned nonzero reserved ${label} fields`);
      }
    }
  }

  private failIntegrity(message: string): never {
    this.terminal = true;
    throw fatalError(message);
  }
}
