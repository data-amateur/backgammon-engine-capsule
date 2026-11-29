import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type {
  BepAnalysisCapabilities,
  BepAnalyzeCheckerResult,
  BepAnalyzeCubeResult,
  BepLoadBearoffResult,
} from "../../src/protocol/types";

interface EngineMetadata {
  readonly engineId: string;
  readonly name: string;
  readonly version: string;
  readonly buildId: string;
  readonly license: {
    readonly spdxId: string;
    readonly sourceUrl?: string;
    readonly licenseUrl?: string;
  };
  readonly runtime: {
    readonly transport: string;
    readonly approximateDownloadBytes?: number;
    readonly approximateMemoryBytes?: number;
    readonly wasmMemoryBytes?: number;
    readonly wasmMemoryLimitBytes?: number;
  };
  readonly capabilities: {
    readonly moveRanking: boolean;
    readonly analysis?: BepAnalysisCapabilities;
  };
}

interface CapsuleTestResults {
  readonly deeperAnalysis: {
    readonly kind: string;
    readonly payload: BepAnalyzeCheckerResult;
  };
  readonly deeperCubeAnalysis: {
    readonly kind: string;
    readonly payload: BepAnalyzeCubeResult;
  };
  readonly deeperResponseAnalysis: {
    readonly kind: string;
    readonly payload: BepAnalyzeCubeResult;
  };
  readonly analysis: {
    readonly kind: string;
    readonly payload: BepAnalyzeCheckerResult;
  };
  readonly cubeAnalysis: {
    readonly kind: string;
    readonly payload: BepAnalyzeCubeResult;
  };
  readonly responseAnalysis: {
    readonly kind: string;
    readonly payload: BepAnalyzeCubeResult;
  };
  readonly unsupportedAnalysis: {
    readonly kind: string;
    readonly error: { readonly code: string };
  };
  readonly hello: {
    readonly kind: string;
    readonly payload: {
      readonly selectedProtocolVersion: number;
      readonly metadata: EngineMetadata;
    };
  };
  readonly choose: {
    readonly payload: {
      readonly positionRevision: string;
      readonly chosenTurnId: string;
      readonly rankedTurns?: readonly {
        readonly turnId: string;
        readonly rank: number;
        readonly score?: number;
      }[];
    };
  };
  readonly cube: {
    readonly payload: {
      readonly positionRevision: string;
      readonly decision: string;
    };
  };
  readonly postCancelHello: {
    readonly kind: string;
    readonly payload: {
      readonly metadata: EngineMetadata;
    };
  };
  readonly cancelledResultCount: number;
  readonly secondChannelMessageCount: number;
  readonly sandbox: string | null;
  readonly credentialless: boolean;
}

interface AssetRetryResults {
  readonly firstHello: {
    readonly kind: string;
    readonly error: {
      readonly code: string;
      readonly retryable: boolean;
    };
  };
  readonly retryHello: {
    readonly kind: string;
    readonly payload: {
      readonly metadata: EngineMetadata;
    };
  };
  readonly sandbox: string | null;
  readonly credentialless: boolean;
}

interface BearoffLoadResults {
  readonly hello: {
    readonly kind: string;
    readonly payload: {
      readonly metadata: EngineMetadata;
    };
  };
  readonly heuristicCube: {
    readonly kind: string;
    readonly payload: BepAnalyzeCubeResult;
  };
  readonly loadBearoff: {
    readonly kind: string;
    readonly payload: BepLoadBearoffResult;
  };
  readonly exactCube: {
    readonly kind: string;
    readonly payload: BepAnalyzeCubeResult;
  };
  readonly sandbox: string | null;
  readonly credentialless: boolean;
}

const isEngineAsset = (url: string): boolean =>
  /\/gnubg-wasm\.(?:mjs|wasm|data)$/u.test(url);

const isBearoffAsset = (url: string): boolean =>
  /\/gnubg_(?:os|ts)0\.bd$/u.test(url);

test("runs real GNUbg over BEP v1 in an opaque sandbox", async ({
  page,
  request,
}) => {
  const workerUrls: string[] = [];
  const engineAssetUrls = new Set<string>();
  const requestedUrls: string[] = [];
  const consoleErrors: string[] = [];
  page.on("worker", (worker) => workerUrls.push(worker.url()));
  page.on("request", (assetRequest) => {
    requestedUrls.push(assetRequest.url());
    if (isEngineAsset(assetRequest.url())) {
      engineAssetUrls.add(assetRequest.url());
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });

  await page.goto("/");
  await expect(page.locator("#status")).toHaveText("done", {
    timeout: 15_000,
  });

  const error = await page.evaluate(() =>
    Reflect.get(window, "capsuleTestError"),
  );
  expect(error).toBeUndefined();
  const results = await page.evaluate(
    () => Reflect.get(window, "capsuleTestResults") as CapsuleTestResults,
  );

  expect(results.hello.kind, JSON.stringify(results.hello)).toBe("bep.result");
  expect(results.hello.payload.selectedProtocolVersion).toBe(1);
  expect(results.hello.payload.metadata).toMatchObject({
    engineId: "gnubg-capsule",
    name: "GNU Backgammon",
    version: "1.08.003",
    license: {
      spdxId: "GPL-3.0-or-later",
    },
    runtime: {
      transport: "iframe",
    },
    capabilities: {
      moveRanking: true,
    },
  });
  expect(results.hello.payload.metadata.buildId).not.toContain("mock");
  expect(results.hello.payload.metadata).toMatchObject({
    capabilities: {
      analysis: {
        schemaVersions: [1],
        methods: ["analyze-checker", "analyze-cube", "load-bearoff"],
        profiles: ["quick-0ply-v1", "deep-2ply-v1"],
        bearoffDatabases: {
          id: "gnubg-os0-ts0-1.08.003",
          loaded: false,
        },
      },
    },
  });
  expect(results.analysis.kind, JSON.stringify(results.analysis)).toBe(
    "bep.result",
  );
  const checker = results.analysis.payload;
  expect(checker.legalPositionCount).toBe(15);
  expect(checker.evaluatedPositionCount).toBe(15);
  expect(checker.candidates).toHaveLength(6);
  const played = checker.candidates.find(
    ({ id }) => id === checker.playedCandidateId,
  );
  expect(played?.rank).toBe(11);
  expect(played?.resultingBoard.points[4]?.white).toBe(1);
  expect(checker.candidates[0]?.equity).toBeCloseTo(-0.00775571819, 5);
  expect(played?.equity).toBeCloseTo(-0.127965674, 5);
  expect(checker.equityLoss).toBeCloseTo(0.120209956, 5);
  expect(checker.provenance).toMatchObject({
    engineId: "gnubg-capsule",
    engineVersion: "1.08.003",
    depth: 0,
    noise: 0,
    cubeful: true,
    pruning: false,
    requestedProfile: "quick-0ply-v1",
    effectiveProfile: "quick-0ply-v1",
    completion: "complete",
  });
  expect(checker.provenance.assetsId).toMatch(/^sha256-[0-9a-f]{64}$/);
  expect(checker.provenance.buildId).toBe(
    results.hello.payload.metadata.buildId,
  );
  // Independent native double/take fixture, including a wrong responder pass.
  for (const message of [results.cubeAnalysis, results.responseAnalysis]) {
    expect(message.kind, JSON.stringify(message)).toBe("bep.result");
    expect(message.payload.noDoubleEquity).toBeCloseTo(0.796325445, 5);
    expect(message.payload.doubleTakeEquity).toBeCloseTo(0.885209322, 5);
    expect(message.payload.doublePassEquity).toBe(1);
    expect(message.payload.referenceCube).toBe(1);
    expect(message.payload.equityPerspective).toBe("white");
    expect(message.payload.provenance).toEqual(checker.provenance);
  }
  expect(results.cubeAnalysis.payload).toMatchObject({
    actor: "white",
    role: "offer",
    recommendedAction: "double",
  });
  expect(results.cubeAnalysis.payload.equityLoss).toBeCloseTo(0.088883877, 5);
  expect(results.responseAnalysis.payload).toMatchObject({
    actor: "black",
    role: "response",
    recommendedAction: "take",
  });
  expect(results.responseAnalysis.payload.equityLoss).toBeCloseTo(
    0.114790678,
    5,
  );
  const checkerReference = JSON.parse(
    readFileSync(
      new URL(
        "../fixtures/gnubg-deep-analysis-reference-v1.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ).cases.find(
    (item: { context: string }) =>
      item.context === "money-centered-cube-1-played-8-to-5",
  );
  expect(results.deeperAnalysis.kind).toBe("bep.result");
  const deeper = results.deeperAnalysis.payload;
  const deeperPlayed = deeper.candidates.find(
    ({ id }) => id === deeper.playedCandidateId,
  );
  expect(deeper.legalPositionCount).toBe(checkerReference.legalPositionCount);
  expect(deeper.evaluatedPositionCount).toBe(9);
  expect(deeperPlayed?.rank).toBe(checkerReference.playedRank);
  expect(deeperPlayed?.resultingBoard).toEqual(played?.resultingBoard);
  expect(deeper.candidates[0]?.equity).toBeCloseTo(
    checkerReference.bestEquity,
    5,
  );
  expect(deeperPlayed?.equity).toBeCloseTo(checkerReference.playedEquity, 5);
  expect(deeper.equityLoss).toBeCloseTo(checkerReference.equityLoss, 5);
  expect(deeper.provenance).toMatchObject({
    requestedProfile: "deep-2ply-v1",
    effectiveProfile: "deep-2ply-v1",
    depth: 2,
    cubeful: true,
    deterministic: true,
    noise: 0,
    pruning: true,
    completion: "complete",
    filterPolicy: "quick-top2-window160-max8-plus-played-v1",
    buildId: checker.provenance.buildId,
    assetsId: checker.provenance.assetsId,
  });
  expect(deeper.provenance).toEqual(
    results.hello.payload.metadata.capabilities.analysis?.deepProvenance,
  );
  const cubeReference = JSON.parse(
    readFileSync(
      new URL(
        "../fixtures/gnubg-cube-deep-analysis-reference-v1.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ).cases.find((item: { name: string }) => item.name === "double-take");
  for (const message of [
    results.deeperCubeAnalysis,
    results.deeperResponseAnalysis,
  ]) {
    expect(message.kind).toBe("bep.result");
    expect(message.payload.noDoubleEquity).toBeCloseTo(
      cubeReference.noDouble,
      5,
    );
    expect(message.payload.doubleTakeEquity).toBeCloseTo(cubeReference.take, 5);
    expect(message.payload.doublePassEquity).toBeCloseTo(cubeReference.pass, 5);
    expect(message.payload.referenceCube).toBe(1);
    expect(message.payload.equityPerspective).toBe("white");
    expect(message.payload.provenance).toEqual(deeper.provenance);
  }
  expect(results.deeperCubeAnalysis.payload.recommendedAction).toBe(
    "no-double",
  );
  expect(results.deeperCubeAnalysis.payload.equityLoss).toBe(0);
  expect(results.deeperResponseAnalysis.payload.recommendedAction).toBe("take");
  expect(results.deeperResponseAnalysis.payload.equityLoss).toBeCloseTo(
    cubeReference.pass - cubeReference.take,
    5,
  );
  expect(results.unsupportedAnalysis).toMatchObject({
    kind: "bep.error",
    error: { code: "unsupported" },
  });
  const sourceUrl = results.hello.payload.metadata.license.sourceUrl;
  expect(sourceUrl).toBeDefined();
  const sourcePath = new URL(sourceUrl!).pathname;
  const sourceMatch = sourcePath.match(
    /^\/sources\/sha256-([0-9a-f]{64})\/backgammon-engine-capsule-source\.tar\.gz$/u,
  );
  expect(sourceMatch).not.toBeNull();
  expect(requestedUrls).not.toContain(sourceUrl);
  expect(
    results.hello.payload.metadata.runtime.approximateDownloadBytes,
  ).toBeGreaterThan(1_000_000);
  expect(
    results.hello.payload.metadata.runtime.approximateMemoryBytes,
  ).toBeGreaterThanOrEqual(32 * 1024 * 1024);
  expect(results.hello.payload.metadata.runtime.wasmMemoryBytes).toBeGreaterThan(0);
  expect(results.hello.payload.metadata.runtime.wasmMemoryLimitBytes).toBe(128 * 1024 * 1024);
  expect(results.hello.payload.metadata.runtime.wasmMemoryBytes).toBeLessThanOrEqual(
    results.hello.payload.metadata.runtime.wasmMemoryLimitBytes!,
  );

  // These exact fixtures are shared with the native/Node GNUbg goldens. The
  // preferred turn and cube action are deliberately not first, so the old
  // first-legal mock cannot satisfy this test.
  expect(results.choose.payload.positionRevision).toBe("position:checker");
  expect(results.choose.payload.chosenTurnId).toBe("turn:best");
  expect(results.choose.payload.rankedTurns?.[0]).toMatchObject({
    turnId: "turn:best",
    rank: 1,
  });
  expect(results.cube.payload.positionRevision).toBe("position:cube");
  expect(results.cube.payload.decision).toBe("double");

  expect(results.cancelledResultCount).toBe(0);
  expect(results.postCancelHello.kind).toBe("bep.result");
  expect(results.postCancelHello.payload.metadata.engineId).toBe(
    "gnubg-capsule",
  );
  expect(results.secondChannelMessageCount).toBe(0);
  expect(results.sandbox).toBe("allow-scripts");
  expect(results.sandbox).not.toContain("allow-same-origin");
  expect(results.credentialless).toBe(true);
  expect(
    workerUrls.filter((url) => url.startsWith("blob:")).length,
  ).toBeGreaterThanOrEqual(2);
  expect(consoleErrors).toEqual([]);

  const requestedAssets = [...engineAssetUrls];
  expect(requestedAssets.some((url) => url.endsWith(".mjs"))).toBe(true);
  expect(requestedAssets.some((url) => url.endsWith(".wasm"))).toBe(true);
  expect(requestedAssets.some((url) => url.endsWith(".data"))).toBe(true);

  for (const assetUrl of requestedAssets) {
    expect(new URL(assetUrl).pathname).toMatch(
      /^\/engines\/sha256-[0-9a-f]{64}\/gnubg-wasm\.(?:mjs|wasm|data)$/u,
    );
    const response = await request.get(assetUrl);
    expect(response.ok(), assetUrl).toBe(true);
    expect(response.headers()["access-control-allow-origin"], assetUrl).toBe(
      "*",
    );
    expect(response.headers()["cross-origin-resource-policy"], assetUrl).toBe(
      "cross-origin",
    );
    expect(response.headers()["cache-control"], assetUrl).toBe(
      "public, max-age=31536000, immutable",
    );
    const queryResponse = await request.get(`${assetUrl}?cache-probe=1`);
    expect(queryResponse.ok(), assetUrl).toBe(true);
    expect(queryResponse.headers()["cache-control"], assetUrl).toBe(
      "public, max-age=31536000, immutable",
    );
    if (assetUrl.endsWith(".mjs")) {
      expect(response.headers()["content-type"]).toContain("javascript");
    } else if (assetUrl.endsWith(".wasm")) {
      expect(response.headers()["content-type"]).toContain("application/wasm");
    } else {
      expect(response.headers()["content-type"]).not.toContain("text/html");
    }
  }

  const missingEngineAsset = new URL(
    "missing-engine-file.bin",
    requestedAssets[0],
  );
  const missingResponse = await request.get(missingEngineAsset.href);
  expect(missingResponse.headers()["cache-control"]).toBe("no-cache");

  const sourceResponse = await request.get(sourceUrl!);
  expect(sourceResponse.ok()).toBe(true);
  expect(sourceResponse.headers()["access-control-allow-origin"]).toBe("*");
  expect(sourceResponse.headers()["cross-origin-resource-policy"]).toBe(
    "cross-origin",
  );
  expect(sourceResponse.headers()["cache-control"]).toBe(
    "public, max-age=31536000, immutable",
  );
  expect(sourceResponse.headers()["content-type"]).toContain(
    "application/gzip",
  );
  expect(sourceResponse.headers()["content-encoding"]).toBe("identity");
  expect(sourceResponse.headers()["content-disposition"]).toBe(
    "attachment; filename=backgammon-engine-capsule-source.tar.gz",
  );
  const sourceBytes = await sourceResponse.body();
  expect(sourceBytes.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
  expect(createHash("sha256").update(sourceBytes).digest("hex")).toBe(
    sourceMatch![1],
  );

  const sourceNoticeResponse = await request.get(
    "http://localhost:4174/SOURCE.txt",
  );
  expect(sourceNoticeResponse.ok()).toBe(true);
  expect(sourceNoticeResponse.headers()["cache-control"]).toBe("no-cache");
  const sourceNotice = await sourceNoticeResponse.text();
  expect(sourceNotice).toContain(sourceUrl!);
  expect(sourceNotice).toContain(sourceMatch![1]);
});

test("recreates a fresh module after a real WASM asset failure", async ({
  page,
}) => {
  const workerUrls: string[] = [];
  let blobWorkerGeneration = 0;
  let failedWasmRequests = 0;
  let continuedWasmRequests = 0;
  page.on("worker", (worker) => {
    const workerUrl = worker.url();
    workerUrls.push(workerUrl);
    if (workerUrl.startsWith("blob:")) {
      blobWorkerGeneration += 1;
    }
  });
  await page.route(/\/gnubg-wasm\.wasm$/u, async (route) => {
    // Emscripten can retry a failed streaming instantiation with another
    // fetch (and, depending on the runtime, an XHR fallback). Reject every
    // WASM request from the first module instance so it cannot recover in
    // place. The controller must create a fresh Worker before loading is
    // allowed to succeed.
    if (blobWorkerGeneration < 2) {
      failedWasmRequests += 1;
      await route.fulfill({
        status: 404,
        contentType: "text/plain",
        body: "intentional test failure",
      });
      return;
    }
    continuedWasmRequests += 1;
    await route.continue();
  });

  await page.goto("/?asset-retry=1");
  await expect(page.locator("#status")).toHaveText("done", {
    timeout: 15_000,
  });

  const error = await page.evaluate(() =>
    Reflect.get(window, "capsuleTestError"),
  );
  expect(error).toBeUndefined();
  const results = await page.evaluate(
    () => Reflect.get(window, "capsuleTestResults") as AssetRetryResults,
  );

  expect(results.firstHello.kind).toBe("bep.error");
  expect(results.firstHello.error).toMatchObject({
    code: "asset-load-failed",
    retryable: true,
  });
  expect(results.retryHello.kind).toBe("bep.result");
  expect(results.retryHello.payload.metadata).toMatchObject({
    engineId: "gnubg-capsule",
    version: "1.08.003",
    license: { spdxId: "GPL-3.0-or-later" },
  });
  expect(failedWasmRequests).toBeGreaterThan(0);
  expect(continuedWasmRequests).toBeGreaterThan(0);
  expect(
    workerUrls.filter((url) => url.startsWith("blob:")).length,
  ).toBeGreaterThanOrEqual(2);
  expect(results.sandbox).toBe("allow-scripts");
  expect(results.credentialless).toBe(true);
});

test("loads optional bearoff databases on demand inside the opaque sandbox", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const bearoffAssetUrls = new Set<string>();
  const consoleErrors: string[] = [];
  page.on("request", (assetRequest) => {
    if (isBearoffAsset(assetRequest.url())) {
      bearoffAssetUrls.add(assetRequest.url());
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });

  await page.goto("/?bearoff=1");
  await expect(page.locator("#status")).toHaveText("done", {
    timeout: 60_000,
  });

  const error = await page.evaluate(() =>
    Reflect.get(window, "capsuleTestError"),
  );
  expect(error).toBeUndefined();
  const results = await page.evaluate(
    () => Reflect.get(window, "capsuleTestResults") as BearoffLoadResults,
  );

  expect(results.sandbox).toBe("allow-scripts");
  expect(results.credentialless).toBe(true);
  expect(results.hello.kind).toBe("bep.result");
  expect(
    results.hello.payload.metadata.capabilities.analysis?.bearoffDatabases
      ?.loaded,
  ).toBe(false);
  expect(results.heuristicCube.kind).toBe("bep.result");
  expect(results.heuristicCube.payload.provenance.bearoff).toBe(
    "gnubg-heuristic-1.08.003-no-database",
  );
  expect(results.loadBearoff.kind, JSON.stringify(results.loadBearoff)).toBe(
    "bep.result",
  );
  expect(results.loadBearoff.payload.loaded).toBe(true);
  expect(
    results.loadBearoff.payload.metadata.capabilities.analysis?.bearoffDatabases
      ?.loaded,
  ).toBe(true);
  expect(
    results.loadBearoff.payload.metadata.capabilities.analysis?.quickProvenance
      ?.bearoff,
  ).toBe("gnubg-os0-ts0-1.08.003");
  expect(results.exactCube.kind).toBe("bep.result");
  expect(results.exactCube.payload.provenance.bearoff).toBe(
    "gnubg-os0-ts0-1.08.003",
  );
  // This 6x6 bearoff cube position shifts from ~0.9043 (heuristic) to ~0.7608
  // with the exact two-sided cubeful database, proving the DB is active in WASM.
  expect(results.exactCube.payload.noDoubleEquity).not.toBeCloseTo(
    results.heuristicCube.payload.noDoubleEquity,
    2,
  );
  expect(consoleErrors).toEqual([]);

  const requestedBearoff = [...bearoffAssetUrls];
  expect(requestedBearoff.some((url) => url.endsWith("gnubg_os0.bd"))).toBe(
    true,
  );
  expect(requestedBearoff.some((url) => url.endsWith("gnubg_ts0.bd"))).toBe(
    true,
  );
  for (const assetUrl of requestedBearoff) {
    const response = await request.get(assetUrl);
    expect(response.ok(), assetUrl).toBe(true);
    expect(response.headers()["access-control-allow-origin"], assetUrl).toBe(
      "*",
    );
    expect(response.headers()["cross-origin-resource-policy"], assetUrl).toBe(
      "cross-origin",
    );
    expect(response.headers()["cache-control"], assetUrl).toBe(
      "public, max-age=31536000, immutable",
    );
  }
});

test("serves the capsule with restrictive security headers", async ({
  request,
}) => {
  const response = await request.get("http://localhost:4174/");
  expect(response.ok()).toBe(true);
  expect(response.headers()["cache-control"]).toBe("no-cache");
  expect(response.headers()["access-control-allow-origin"]).toBe("*");
  expect(response.headers()["cross-origin-resource-policy"]).toBe(
    "cross-origin",
  );
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  expect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  const csp = response.headers()["content-security-policy"];
  expect(csp).toContain("worker-src blob:");
  expect(csp).toContain("frame-ancestors http://localhost:3100");
  expect(csp).not.toContain("'unsafe-inline'");
  const scriptSources = csp
    .split(";")
    .map((directive) => directive.trim().split(/\s+/u))
    .find(([name]) => name === "script-src")
    ?.slice(1);
  expect(scriptSources).toContain("'wasm-unsafe-eval'");
  expect(scriptSources).not.toContain("'unsafe-eval'");
  const body = await response.text();
  expect(body).toContain('<meta name="robots" content="noindex, nofollow" />');
  expect(body).toContain("GNU Backgammon");
  expect(body).not.toContain("GPL-free deterministic mock");

  const worker = await request.get(
    "http://localhost:4174/gnubg-engine.worker.js",
  );
  expect(worker.ok()).toBe(true);
  expect(worker.headers()["cache-control"]).toBe("no-cache");

  const robots = await request.get("http://localhost:4174/robots.txt");
  expect(robots.ok()).toBe(true);
  expect(await robots.text()).toBe("User-agent: *\nDisallow: /\n");
});
