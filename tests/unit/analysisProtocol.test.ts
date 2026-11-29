import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BEP_ANALYSIS_SCHEMA_VERSION,
  BEP_GNUBG_BEAROFF_DATABASE_ID,
  BEP_GNUBG_BEAROFF_HEURISTIC_ID,
  BEP_PROTOCOL,
  BEP_VERSION,
  type BepEngineMetadata,
  type BepLoadBearoffRequest,
  type BepLoadBearoffResult,
  type BepRequestMessage,
  type BepResultMessage,
} from "../../src/protocol/types";
import {
  bepCheckerAnalysisMatchesRequest,
  bepCubeAnalysisMatchesRequest,
  bepLoadBearoffMatchesRequest,
  hasBepAnalysisCapability,
  hasBepBearoffCapability,
  isBepEngineToHostMessage,
  isBepHostToEngineMessage,
  isBepAnalyzeCheckerResult,
  isBepAnalyzeCubeResult,
  isBepLoadBearoffRequest,
  isBepLoadBearoffResult,
} from "../../src/protocol/validation";

const serialized = readFileSync(
  new URL("../fixtures/bep-analysis-v1.json", import.meta.url),
);
const corpus = JSON.parse(serialized.toString("utf8")) as {
  validHostMessages: unknown[];
  validEngineMessages: unknown[];
  invalidHostMessages: unknown[];
  invalidEngineMessages: unknown[];
};
const request = corpus
  .validHostMessages[0] as BepRequestMessage<"analyze-checker">;
const response = corpus
  .validEngineMessages[0] as BepResultMessage<"analyze-checker">;

describe("shared serialized analysis contract v1", () => {
  it("pins the same corpus used by the application protocol tests", () => {
    expect(createHash("sha256").update(serialized).digest("hex")).toBe(
      "9a908e34d16067c08a1050142f901bc58dcede4233533c8a423cba8cdb093a0d",
    );
  });
  it("accepts compatible requests/results and rejects malformed serialized messages", () => {
    for (const message of corpus.validHostMessages)
      expect(isBepHostToEngineMessage(message)).toBe(true);
    for (const message of corpus.validEngineMessages)
      expect(isBepEngineToHostMessage(message)).toBe(true);
    for (const message of corpus.invalidHostMessages)
      expect(isBepHostToEngineMessage(message)).toBe(false);
    for (const message of corpus.invalidEngineMessages)
      expect(isBepEngineToHostMessage(message)).toBe(false);
  });
  it("keeps old capsule handshakes valid and gates unadvertised methods/profiles", () => {
    const oldHello = corpus.validEngineMessages[1] as BepResultMessage<"hello">;
    const newHello = corpus.validEngineMessages[2] as BepResultMessage<"hello">;
    expect(
      hasBepAnalysisCapability(
        oldHello.payload.metadata,
        "analyze-checker",
        "quick-0ply-v1",
      ),
    ).toBe(false);
    expect(
      hasBepAnalysisCapability(
        newHello.payload.metadata,
        "analyze-checker",
        "quick-0ply-v1",
      ),
    ).toBe(true);
    expect(
      hasBepAnalysisCapability(
        newHello.payload.metadata,
        "analyze-cube",
        "quick-0ply-v1",
      ),
    ).toBe(false);
    expect(
      hasBepAnalysisCapability(
        newHello.payload.metadata,
        "analyze-checker",
        "deep-2ply-v1",
      ),
    ).toBe(false);
  });
  it("requires revision, actor, profile, played-board and canonical segment correlation", () => {
    expect(
      bepCheckerAnalysisMatchesRequest(request.payload, response.payload),
    ).toBe(true);
    expect(
      bepCheckerAnalysisMatchesRequest(request.payload, {
        ...response.payload,
        positionRevision: "position:stale",
      }),
    ).toBe(false);
    expect(
      bepCheckerAnalysisMatchesRequest(request.payload, {
        ...response.payload,
        actor: "black",
      }),
    ).toBe(false);
    expect(
      bepCheckerAnalysisMatchesRequest(
        {
          ...request.payload,
          expectedResultingBoard: request.payload.position.board,
        },
        response.payload,
      ),
    ).toBe(false);
    const candidates = response.payload.candidates.map((candidate) => ({
      ...candidate,
      segments: [],
    }));
    expect(
      bepCheckerAnalysisMatchesRequest(request.payload, {
        ...response.payload,
        candidates,
      }),
    ).toBe(false);
  });
  it("rejects nonfinite numbers without arbitrarily bounding normalized equity", () => {
    for (const equity of [NaN, Infinity, -Infinity]) {
      const candidates = response.payload.candidates.map((candidate) => ({
        ...candidate,
        equity,
      }));
      expect(
        isBepAnalyzeCheckerResult({ ...response.payload, candidates }),
      ).toBe(false);
    }
    const candidates = response.payload.candidates.map((candidate) => ({
      ...candidate,
      equity: 7.125,
    }));
    expect(isBepAnalyzeCheckerResult({ ...response.payload, candidates })).toBe(
      true,
    );
  });
  it("correlates both cube roles and all recorded actions to the pre-offer reference", () => {
    const requests = corpus.validHostMessages.filter((message) => (message as BepRequestMessage).method === "analyze-cube") as BepRequestMessage<"analyze-cube">[];
    const results = corpus.validEngineMessages.filter((message) => (message as BepResultMessage).method === "analyze-cube") as BepResultMessage<"analyze-cube">[];
    requests.forEach(({ payload: cube }, index) => {
      const result = results[index]!.payload;
      expect(bepCubeAnalysisMatchesRequest(cube, result)).toBe(true);
      for (const changed of [
        { positionRevision: "cube:stale" },
        { referenceCube: 2 },
        {
          actor:
            result.actor === "white" ? ("black" as const) : ("white" as const),
        },
        {
          equityPerspective:
            result.equityPerspective === "white"
              ? ("black" as const)
              : ("white" as const),
        },
        { recordedActionEquity: result.recordedActionEquity + 0.1 },
        { equityLoss: result.equityLoss + 0.1 },
      ])
        expect(
          bepCubeAnalysisMatchesRequest(cube, { ...result, ...changed }),
        ).toBe(false);
    });
  });
  it("checks cube recommendations and too-good semantics without bounding equities", () => {
    const result = (
      corpus.validEngineMessages[4] as BepResultMessage<"analyze-cube">
    ).payload;
    expect(
      isBepAnalyzeCubeResult({ ...result, recommendedAction: "no-double" }),
    ).toBe(false);
    expect(isBepAnalyzeCubeResult({ ...result, tooGood: true })).toBe(false);
    for (const equity of [NaN, Infinity, -Infinity])
      for (const field of [
        "noDoubleEquity",
        "doubleTakeEquity",
        "doublePassEquity",
        "recordedActionEquity",
        "equityLoss",
      ])
        expect(isBepAnalyzeCubeResult({ ...result, [field]: equity })).toBe(
          false,
        );
    expect(
      isBepAnalyzeCubeResult({
        ...result,
        noDoubleEquity: 7.125,
        doubleTakeEquity: 8,
        doublePassEquity: 9,
        recordedActionEquity: 7.125,
        equityLoss: 0.875,
      }),
    ).toBe(true);
  });

  it("validates load-bearoff capabilities, requests, results, and provenance", () => {
    const baseHello = corpus.validEngineMessages[2] as BepResultMessage<"hello">;
    const osSha = "a".repeat(64);
    const tsSha = "b".repeat(64);
    const makeMetadata = (loaded: boolean): BepEngineMetadata => {
      const bearoff = loaded
        ? BEP_GNUBG_BEAROFF_DATABASE_ID
        : BEP_GNUBG_BEAROFF_HEURISTIC_ID;
      const baseAnalysis = baseHello.payload.metadata.capabilities.analysis!;
      return {
        ...baseHello.payload.metadata,
        capabilities: {
          ...baseHello.payload.metadata.capabilities,
          analysis: {
            ...baseAnalysis,
            methods: [...baseAnalysis.methods, "load-bearoff"],
            quickProvenance: {
              ...response.payload.provenance,
              bearoff,
            },
            bearoffDatabases: {
              id: BEP_GNUBG_BEAROFF_DATABASE_ID,
              loaded,
              approximateDownloadBytes: 8_296_036,
              approximateTransferBytes: 6_806_598,
              oneSidedSha256: osSha,
              twoSidedSha256: tsSha,
            },
          },
        },
      };
    };

    const unloadedMeta = makeMetadata(false);
    const loadedMeta = makeMetadata(true);
    expect(hasBepBearoffCapability(baseHello.payload.metadata)).toBe(false);
    expect(hasBepBearoffCapability(unloadedMeta)).toBe(true);
    expect(hasBepBearoffCapability(loadedMeta)).toBe(true);

    const loadRequest: BepLoadBearoffRequest = {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      database: BEP_GNUBG_BEAROFF_DATABASE_ID,
    };
    const loadResult: BepLoadBearoffResult = {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      loaded: true,
      elapsedMs: 42.5,
      metadata: loadedMeta,
    };
    const nonce = request.sessionNonce;
    expect(isBepLoadBearoffRequest(loadRequest)).toBe(true);
    expect(isBepLoadBearoffRequest({ ...loadRequest, database: "unknown" })).toBe(false);
    expect(isBepLoadBearoffRequest({ ...loadRequest, schemaVersion: 2 })).toBe(false);
    expect(
      isBepHostToEngineMessage({
        protocol: BEP_PROTOCOL,
        version: BEP_VERSION,
        sessionNonce: nonce,
        kind: "bep.request",
        requestId: "req:bearoff:1",
        method: "load-bearoff",
        payload: loadRequest,
      }),
    ).toBe(true);

    expect(isBepLoadBearoffResult(loadResult)).toBe(true);
    expect(bepLoadBearoffMatchesRequest(loadRequest, loadResult)).toBe(true);
    expect(
      isBepEngineToHostMessage({
        protocol: BEP_PROTOCOL,
        version: BEP_VERSION,
        sessionNonce: nonce,
        kind: "bep.result",
        requestId: "req:bearoff:1",
        method: "load-bearoff",
        payload: loadResult,
      }),
    ).toBe(true);

    // Reject loaded=false metadata, mismatched provenance, bad hashes, and negative/NaN elapsedMs.
    expect(isBepLoadBearoffResult({ ...loadResult, metadata: unloadedMeta })).toBe(false);
    expect(isBepLoadBearoffResult({ ...loadResult, elapsedMs: -1 })).toBe(false);
    expect(isBepLoadBearoffResult({ ...loadResult, elapsedMs: Number.NaN })).toBe(false);
    expect(
      isBepLoadBearoffResult({
        ...loadResult,
        metadata: {
          ...loadedMeta,
          capabilities: {
            ...loadedMeta.capabilities,
            analysis: {
              ...loadedMeta.capabilities.analysis!,
              quickProvenance: {
                ...response.payload.provenance,
                bearoff: BEP_GNUBG_BEAROFF_HEURISTIC_ID,
              },
            },
          },
        },
      }),
    ).toBe(false);
    expect(
      isBepEngineToHostMessage({
        protocol: BEP_PROTOCOL,
        version: BEP_VERSION,
        sessionNonce: nonce,
        kind: "bep.result",
        requestId: "req:hello:bad-sha",
        method: "hello",
        payload: {
          selectedProtocolVersion: BEP_VERSION,
          metadata: {
            ...unloadedMeta,
            capabilities: {
              ...unloadedMeta.capabilities,
              analysis: {
                ...unloadedMeta.capabilities.analysis!,
                bearoffDatabases: {
                  ...unloadedMeta.capabilities.analysis!.bearoffDatabases!,
                  oneSidedSha256: "not-a-sha256",
                },
              },
            },
          },
        },
      }),
    ).toBe(false);
  });
});
