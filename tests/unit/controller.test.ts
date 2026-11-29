import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type {
  BepBearoffId,
  BepEngineError,
  BepMethod,
  BepRequestMessage,
  BepEngineMetadata,
  BepAnalyzeCheckerResult,
} from "../../src/protocol/types";
import {
  BEP_ANALYSIS_SCHEMA_VERSION,
  BEP_GNUBG_BEAROFF_DATABASE_ID,
  BEP_GNUBG_BEAROFF_HEURISTIC_ID,
  BEP_PROTOCOL,
  BEP_VERSION,
} from "../../src/protocol/types";
import type { GnubgAssetUrls } from "../../src/worker/gnubgEngine";
import { GNUBG_ENGINE_METADATA } from "../../src/worker/gnubgEngine";
import { createChooseRequest } from "./fixtures";

interface RuntimeHandlersDouble {
  readonly onResult: (
    requestId: string,
    method: BepMethod,
    payload: unknown,
  ) => void;
  readonly onError: (
    requestId: string,
    method: BepMethod,
    error: BepEngineError,
  ) => void;
  readonly onBearoffPreloadFailed?: (error: BepEngineError) => void;
  readonly onFatal: (error: Error) => void;
}

interface RuntimeDouble {
  readonly handlers: RuntimeHandlersDouble;
  readonly preloadBearoff?: BepBearoffId;
  readonly start: () => Promise<void>;
  readonly request: (request: BepRequestMessage) => void;
  readonly cancel: (requestId: string) => void;
  readonly dispose: () => void;
}

const runtimeHarness = vi.hoisted(() => ({
  instances: [] as RuntimeDouble[],
  startFactory: (): Promise<void> => Promise.resolve(),
}));

vi.mock("../../src/capsule/workerRuntime", () => ({
  WorkerRuntimeStartupError: class WorkerRuntimeStartupError extends Error {
    public constructor(public readonly bepError: BepEngineError) {
      super(bepError.message);
    }
  },
  WorkerRuntime: class {
    public readonly start = vi.fn(() => runtimeHarness.startFactory());
    public readonly request = vi.fn(() => undefined);
    public readonly dispose = vi.fn(() => undefined);
    public readonly cancel = vi.fn(() => {
      this.dispose();
    });

    public constructor(
      _workerAssetUrl: string,
      _engineAssets: GnubgAssetUrls,
      public readonly handlers: RuntimeHandlersDouble,
      public readonly preloadBearoff?: BepBearoffId,
    ) {
      runtimeHarness.instances.push(this);
    }
  },
}));

import { CapsuleController } from "../../src/capsule/controller";
import { WorkerRuntimeStartupError } from "../../src/capsule/workerRuntime";

const NONCE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PARENT_ORIGIN = "http://localhost:3100";

class WindowDouble extends EventTarget {
  public constructor(public readonly parent: MessageEventSource) {
    super();
  }
}

interface Connection {
  readonly controller: CapsuleController;
  readonly hostPort: MessagePort;
  readonly received: unknown[];
}

const connections: Connection[] = [];

function createWindowMessage(
  parent: MessageEventSource,
  port: MessagePort,
): Event {
  const event = new Event("message");
  Object.defineProperties(event, {
    source: { value: parent },
    origin: { value: PARENT_ORIGIN },
    ports: { value: [port] },
    data: {
      value: {
        protocol: BEP_PROTOCOL,
        version: BEP_VERSION,
        sessionNonce: NONCE,
        kind: "bep.channel-connect",
      },
    },
  });
  return event;
}

function connectController(): Connection {
  const parent = {} as MessageEventSource;
  const windowDouble = new WindowDouble(parent);
  vi.stubGlobal("window", windowDouble);

  const channel = new MessageChannel();
  const received: unknown[] = [];
  channel.port2.addEventListener("message", (event) => {
    received.push(event.data);
  });
  channel.port2.start();

  const controller = new CapsuleController({
    allowedParentOrigins: new Set([PARENT_ORIGIN]),
    workerAssetUrl: "http://localhost:4174/gnubg-engine.worker.js",
    engineAssets: {
      moduleUrl: "http://localhost:4174/gnubg-wasm.mjs",
      wasmUrl: "http://localhost:4174/gnubg-wasm.wasm",
      dataUrl: "http://localhost:4174/gnubg-wasm.data",
    },
  });
  controller.start();
  windowDouble.dispatchEvent(createWindowMessage(parent, channel.port1));

  const connection = {
    controller,
    hostPort: channel.port2,
    received,
  };
  connections.push(connection);
  return connection;
}

function createChooseMessage(
  requestId = "request:choose",
): BepRequestMessage<"choose-turn"> {
  return {
    protocol: BEP_PROTOCOL,
    version: BEP_VERSION,
    sessionNonce: NONCE,
    kind: "bep.request",
    requestId,
    method: "choose-turn",
    payload: createChooseRequest(),
  };
}

function createHelloMessage(
  requestId = "request:hello",
): BepRequestMessage<"hello"> {
  return {
    protocol: BEP_PROTOCOL,
    version: BEP_VERSION,
    sessionNonce: NONCE,
    kind: "bep.request",
    requestId,
    method: "hello",
    payload: {
      supportedProtocolVersions: [BEP_VERSION],
      host: { name: "Controller unit test", version: "1" },
    },
  };
}

function createDeferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function getRuntime(index = 0): Promise<RuntimeDouble> {
  await vi.waitFor(() =>
    expect(runtimeHarness.instances.length).toBeGreaterThan(index),
  );
  return runtimeHarness.instances[index] as RuntimeDouble;
}

beforeEach(() => {
  runtimeHarness.instances.length = 0;
  runtimeHarness.startFactory = () => Promise.resolve();
});

afterEach(() => {
  for (const connection of connections.splice(0)) {
    connection.controller.dispose();
    connection.hostPort.close();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const analysisCorpus = JSON.parse(readFileSync(
  new URL("../fixtures/bep-analysis-v1.json", import.meta.url), "utf8",
));

function createAnalysisMessage(requestId = "request:analysis"): BepRequestMessage<"analyze-checker"> {
  return { ...analysisCorpus.validHostMessages[0], requestId };
}

function analysisResult(): BepAnalyzeCheckerResult {
  const payload = analysisCorpus.validEngineMessages[0].payload as BepAnalyzeCheckerResult;
  return { ...payload, provenance: { ...payload.provenance, buildId: GNUBG_ENGINE_METADATA.buildId } };
}

async function completeHello(
  connection: ReturnType<typeof connectController>,
  metadata: BepEngineMetadata = GNUBG_ENGINE_METADATA,
) {
  const message = createHelloMessage();
  connection.hostPort.postMessage(message);
  const runtime = await getRuntime();
  await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledWith(message));
  runtime.handlers.onResult(message.requestId, "hello", { selectedProtocolVersion: 1, metadata });
  await vi.waitFor(() => expect(connection.received).toContainEqual(
    expect.objectContaining({ kind: "bep.result", requestId: message.requestId }),
  ));
  return runtime;
}

describe("analysis controller lifecycle", () => {
  it("gates analysis before hello and when an old capsule omits the capability", async () => {
    const connection = connectController();
    const before = createAnalysisMessage("request:before-hello");
    connection.hostPort.postMessage(before);
    await vi.waitFor(() => expect(connection.received).toContainEqual(expect.objectContaining({
      requestId: before.requestId, error: expect.objectContaining({ code: "not-ready" }),
    })));
    expect(runtimeHarness.instances).toHaveLength(0);
    const capabilities = { ...GNUBG_ENGINE_METADATA.capabilities };
    delete capabilities.analysis;
    const runtime = await completeHello(connection, { ...GNUBG_ENGINE_METADATA, capabilities });
    const unsupported = createAnalysisMessage("request:old-capsule");
    connection.hostPort.postMessage(unsupported);
    await vi.waitFor(() => expect(connection.received).toContainEqual(expect.objectContaining({
      requestId: unsupported.requestId, error: expect.objectContaining({ code: "unsupported" }),
    })));
    expect(runtime.request).not.toHaveBeenCalledWith(unsupported);
  });
  it("correlates one analysis request, ignores duplicate responses, and rejects concurrent computation", async () => {
    const connection = connectController();
    const runtime = await completeHello(connection);
    const message = createAnalysisMessage();
    connection.hostPort.postMessage(message);
    await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledWith(message));
    const concurrent = createChooseMessage("request:concurrent");
    connection.hostPort.postMessage(concurrent);
    await vi.waitFor(() => expect(connection.received).toContainEqual(expect.objectContaining({
      requestId: concurrent.requestId, error: expect.objectContaining({ code: "busy" }),
    })));
    runtime.handlers.onError(message.requestId, "choose-turn", {
      code: "illegal-turn", message: "Uncorrelated error", retryable: false,
    });
    runtime.handlers.onResult(message.requestId, "analyze-checker", analysisResult());
    runtime.handlers.onResult(message.requestId, "analyze-checker", analysisResult());
    await vi.waitFor(() => expect(connection.received.filter((result) =>
      typeof result === "object" && result !== null &&
      Reflect.get(result, "requestId") === message.requestId)).toHaveLength(1));
    expect(connection.received).toContainEqual(expect.objectContaining({
      requestId: message.requestId, kind: "bep.result",
    }));
  });
  it("rejects stale revisions, wrong actors and false provenance", async () => {
    const connection = connectController();
    const runtime = await completeHello(connection);
    const variants = [
      { ...analysisResult(), positionRevision: "position:stale" },
      { ...analysisResult(), actor: "black" },
      { ...analysisResult(), provenance: { ...analysisResult().provenance, buildId: "other-build" } },
    ];
    for (const [index, payload] of variants.entries()) {
      const message = createAnalysisMessage("request:invalid:" + index);
      connection.hostPort.postMessage(message);
      await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledWith(message));
      runtime.handlers.onResult(message.requestId, "analyze-checker", payload);
      await vi.waitFor(() => expect(connection.received).toContainEqual(expect.objectContaining({
        requestId: message.requestId, error: expect.objectContaining({ code: "internal-error" }),
      })));
    }
  });
  it.each(["caller", "timeout"] as const)("terminates %s work, ignores late results, and starts a fresh runtime", async (reason) => {
    let deadline: (() => void) | undefined;
    const nativeSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]
    ) => {
      if (delay === 10_000) {
        deadline = () => callback(...args);
        return 987 as unknown as ReturnType<typeof globalThis.setTimeout>;
      }
      return nativeSetTimeout(callback, delay, ...args);
    }) as typeof globalThis.setTimeout);
    const connection = connectController();
    const runtime = await completeHello(connection);
    const message = createAnalysisMessage("request:interrupted");
    connection.hostPort.postMessage(message);
    await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledWith(message));
    if (reason === "timeout") deadline?.();
    else connection.hostPort.postMessage({
      protocol: BEP_PROTOCOL, version: BEP_VERSION, sessionNonce: NONCE,
      kind: "bep.cancel", requestId: message.requestId, reason,
    });
    await vi.waitFor(() => expect(runtime.cancel).toHaveBeenCalledWith(message.requestId));
    runtime.handlers.onResult(message.requestId, "analyze-checker", analysisResult());
    const next = createAnalysisMessage("request:retry-analysis");
    connection.hostPort.postMessage(next);
    const fresh = await getRuntime(1);
    await vi.waitFor(() => expect(fresh.request).toHaveBeenCalledWith(next));
    fresh.handlers.onResult(next.requestId, "analyze-checker", analysisResult());
    await vi.waitFor(() => expect(connection.received).toContainEqual(expect.objectContaining({
      kind: "bep.result", requestId: next.requestId,
    })));
    expect(connection.received.filter((result) =>
      typeof result === "object" && result !== null &&
      Reflect.get(result, "kind") === "bep.result" &&
      Reflect.get(result, "requestId") === message.requestId)).toHaveLength(0);
    if (reason === "timeout") expect(connection.received).toContainEqual(expect.objectContaining({
      requestId: message.requestId, error: expect.objectContaining({ code: "timeout" }),
    }));
  });
});

describe("CapsuleController", () => {
  it("preserves a structured engine startup error", async () => {
    const startupError: BepEngineError = {
      code: "version-mismatch",
      message: "GNUbg ABI descriptor is unsupported",
      retryable: false,
      details: { wasmStatus: 9 },
    };
    runtimeHarness.startFactory = () =>
      Promise.reject(new WorkerRuntimeStartupError(startupError));
    const { hostPort, received } = connectController();
    const request = createChooseMessage();
    hostPort.postMessage(request);

    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: request.requestId,
          error: startupError,
        }),
      ),
    );
  });

  it("classifies an unstructured startup exception as an internal error", async () => {
    runtimeHarness.startFactory = () =>
      Promise.reject(new Error("unexpected controller startup failure"));
    const { hostPort, received } = connectController();
    const request = createChooseMessage();
    hostPort.postMessage(request);

    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: request.requestId,
          error: {
            code: "internal-error",
            message: "Engine runtime failed unexpectedly during startup",
            retryable: false,
          },
        }),
      ),
    );
  });

  it("rejects a duplicate active request ID", async () => {
    const { hostPort, received } = connectController();
    const request = createChooseMessage();
    hostPort.postMessage(request);
    const runtime = await getRuntime();
    await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledOnce());

    hostPort.postMessage(request);

    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: request.requestId,
          error: expect.objectContaining({ code: "busy" }),
        }),
      ),
    );
  });

  it("cancels a request before runtime startup completes", async () => {
    const startup = createDeferred();
    runtimeHarness.startFactory = () => startup.promise;
    const { hostPort } = connectController();
    const request = createChooseMessage();
    hostPort.postMessage(request);
    const runtime = await getRuntime();

    hostPort.postMessage({
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: NONCE,
      kind: "bep.cancel",
      requestId: request.requestId,
      reason: "caller",
    });
    await vi.waitFor(() =>
      expect(runtime.cancel).toHaveBeenCalledWith(request.requestId),
    );

    startup.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runtime.request).not.toHaveBeenCalled();
  });

  it("terminates a cancelled runtime and recreates it for the next request", async () => {
    const { hostPort, received } = connectController();
    const cancelledRequest = createChooseMessage("request:cancelled");
    hostPort.postMessage(cancelledRequest);
    const firstRuntime = await getRuntime();
    await vi.waitFor(() =>
      expect(firstRuntime.request).toHaveBeenCalledOnce(),
    );

    hostPort.postMessage({
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: NONCE,
      kind: "bep.cancel",
      requestId: cancelledRequest.requestId,
      reason: "caller",
    });
    await vi.waitFor(() =>
      expect(firstRuntime.cancel).toHaveBeenCalledWith(
        cancelledRequest.requestId,
      ),
    );

    const nextRequest = createChooseMessage("request:next");
    hostPort.postMessage(nextRequest);
    const secondRuntime = await getRuntime(1);
    await vi.waitFor(() =>
      expect(secondRuntime.request).toHaveBeenCalledWith(nextRequest),
    );

    firstRuntime.handlers.onFatal(new Error("late old-runtime failure"));
    expect(secondRuntime.dispose).not.toHaveBeenCalled();

    secondRuntime.handlers.onResult(nextRequest.requestId, nextRequest.method, {
      positionRevision: nextRequest.payload.position.revision,
      chosenTurnId: nextRequest.payload.legalTurns[0]?.id,
      stats: { elapsedMs: 1, completed: true },
    });
    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          kind: "bep.result",
          requestId: nextRequest.requestId,
        }),
      ),
    );
    expect(
      received.some(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          Reflect.get(message, "requestId") === cancelledRequest.requestId,
      ),
    ).toBe(false);
  });

  it("terminates an over-budget runtime and recreates it for the next request", async () => {
    let budgetDeadline: (() => void) | undefined;
    const nativeSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation((
      (callback: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]) => {
        if (delay === 500) {
          budgetDeadline = () => callback(...args);
          return 987 as unknown as ReturnType<typeof globalThis.setTimeout>;
        }
        return nativeSetTimeout(callback, delay, ...args);
      }
    ) as typeof globalThis.setTimeout);

    const { hostPort, received } = connectController();
    const timedRequest = createChooseMessage("request:timed");
    hostPort.postMessage(timedRequest);
    const firstRuntime = await getRuntime();
    await vi.waitFor(() =>
      expect(firstRuntime.request).toHaveBeenCalledWith(timedRequest),
    );
    expect(budgetDeadline).toBeDefined();

    budgetDeadline?.();
    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: timedRequest.requestId,
          error: {
            code: "timeout",
            message: "Engine exceeded its 500 ms request budget",
            retryable: true,
          },
        }),
      ),
    );
    expect(firstRuntime.cancel).toHaveBeenCalledWith(timedRequest.requestId);

    const nextRequest = createHelloMessage("request:after-timeout");
    hostPort.postMessage(nextRequest);
    const secondRuntime = await getRuntime(1);
    await vi.waitFor(() =>
      expect(secondRuntime.request).toHaveBeenCalledWith(nextRequest),
    );
  });

  it("fails other active requests when cancellation replaces their runtime", async () => {
    const { hostPort, received } = connectController();
    const cancelledRequest = createChooseMessage("request:cancelled-shared");
    const interruptedRequest = createHelloMessage("request:interrupted");
    hostPort.postMessage(cancelledRequest);
    hostPort.postMessage(interruptedRequest);
    const runtime = await getRuntime();
    await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledTimes(2));

    hostPort.postMessage({
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: NONCE,
      kind: "bep.cancel",
      requestId: cancelledRequest.requestId,
      reason: "timeout",
    });

    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: interruptedRequest.requestId,
          error: expect.objectContaining({
            code: "engine-crash",
            retryable: true,
          }),
        }),
      ),
    );
    expect(
      received.some(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          Reflect.get(message, "requestId") === cancelledRequest.requestId,
      ),
    ).toBe(false);
  });

  it.each([
    ["wrong revision", "position:wrong", "turn:first"],
    ["unknown turn", "position:1", "turn:unknown"],
  ])("rejects an invalid Worker result with %s", async (_label, revision, turnId) => {
    const { hostPort, received } = connectController();
    const request = createChooseMessage();
    hostPort.postMessage(request);
    const runtime = await getRuntime();
    await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledOnce());

    runtime.handlers.onResult(request.requestId, request.method, {
      positionRevision: revision,
      chosenTurnId: turnId,
      stats: { elapsedMs: 1, completed: true },
    });

    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: request.requestId,
          error: expect.objectContaining({ code: "internal-error" }),
        }),
      ),
    );
  });

  it.each([
    {
      label: "an unknown ranked turn",
      candidateLimit: 2,
      rankedTurns: [
        { turnId: "turn:first", rank: 1 },
        { turnId: "turn:unknown", rank: 2 },
      ],
    },
    {
      label: "more rankings than requested",
      candidateLimit: 1,
      rankedTurns: [
        { turnId: "turn:first", rank: 1 },
        { turnId: "turn:second", rank: 2 },
      ],
    },
    {
      label: "a rank-one turn different from the chosen turn",
      candidateLimit: 2,
      rankedTurns: [
        { turnId: "turn:second", rank: 1 },
        { turnId: "turn:first", rank: 2 },
      ],
    },
    {
      label: "an empty ranking list",
      candidateLimit: 2,
      rankedTurns: [],
    },
  ])("rejects $label", async ({ candidateLimit, rankedTurns }) => {
    const { hostPort, received } = connectController();
    const baseRequest = createChooseMessage();
    const request: BepRequestMessage<"choose-turn"> = {
      ...baseRequest,
      payload: {
        ...baseRequest.payload,
        settings: {
          ...baseRequest.payload.settings,
          limits: {
            ...baseRequest.payload.settings.limits,
            candidateLimit,
          },
        },
      },
    };
    hostPort.postMessage(request);
    const runtime = await getRuntime();
    await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledOnce());

    runtime.handlers.onResult(request.requestId, request.method, {
      positionRevision: request.payload.position.revision,
      chosenTurnId: "turn:first",
      rankedTurns,
      stats: { elapsedMs: 1, completed: true },
    });

    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: request.requestId,
          error: expect.objectContaining({ code: "internal-error" }),
        }),
      ),
    );
  });

  it("accepts a correlated ranked-turn result", async () => {
    const { hostPort, received } = connectController();
    const request = createChooseMessage();
    hostPort.postMessage(request);
    const runtime = await getRuntime();
    await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledOnce());

    runtime.handlers.onResult(request.requestId, request.method, {
      positionRevision: request.payload.position.revision,
      chosenTurnId: "turn:first",
      rankedTurns: [
        { turnId: "turn:second", rank: 2, score: 0.25 },
        { turnId: "turn:first", rank: 1, score: 0.5 },
      ],
      stats: { elapsedMs: 1, completed: true },
    });

    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          kind: "bep.result",
          requestId: request.requestId,
        }),
      ),
    );
  });

  it("routes a fatal Worker error to every active request", async () => {
    const { hostPort, received } = connectController();
    hostPort.postMessage(createChooseMessage());
    hostPort.postMessage(createHelloMessage());
    const runtime = await getRuntime();
    await vi.waitFor(() => expect(runtime.request).toHaveBeenCalledTimes(2));

    runtime.handlers.onFatal(new Error("Worker stopped"));

    await vi.waitFor(() => {
      const fatalErrors = received.filter(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          Reflect.get(message, "kind") === "bep.error" &&
          Reflect.get(Reflect.get(message, "error"), "code") ===
            "engine-crash",
      );
      expect(fatalErrors).toHaveLength(2);
    });
    expect(runtime.dispose).toHaveBeenCalledOnce();
  });

  it("does not forward a request after disposal during startup", async () => {
    const startup = createDeferred();
    runtimeHarness.startFactory = () => startup.promise;
    const { controller, hostPort, received } = connectController();
    hostPort.postMessage(createChooseMessage());
    const runtime = await getRuntime();

    controller.dispose();
    startup.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(runtime.request).not.toHaveBeenCalled();
    expect(runtime.dispose).toHaveBeenCalledOnce();
    expect(received).toEqual([]);
  });

  it("gates load-bearoff before hello and when unsupported", async () => {
    const connection = connectController();
    const loadMessage = (requestId: string): BepRequestMessage<"load-bearoff"> => ({
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: NONCE,
      kind: "bep.request",
      requestId,
      method: "load-bearoff",
      payload: {
        schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
        database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      },
    });

    // Rejects load-bearoff before hello.
    const beforeHello = loadMessage("request:bearoff:before");
    connection.hostPort.postMessage(beforeHello);
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({
          requestId: beforeHello.requestId,
          error: expect.objectContaining({ code: "not-ready" }),
        }),
      ),
    );

    // Rejects load-bearoff when capsule metadata omits bearoffDatabases.
    await completeHello(connection, GNUBG_ENGINE_METADATA);
    const unsupported = loadMessage("request:bearoff:unsupported");
    connection.hostPort.postMessage(unsupported);
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({
          requestId: unsupported.requestId,
          error: expect.objectContaining({ code: "unsupported" }),
        }),
      ),
    );
  });

  it("serializes load-bearoff, refreshes metadata, enforces provenance, and preserves DB across worker restarts", async () => {
    const conn2 = connectController();
    const loadMessage = (requestId: string): BepRequestMessage<"load-bearoff"> => ({
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: NONCE,
      kind: "bep.request",
      requestId,
      method: "load-bearoff",
      payload: {
        schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
        database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      },
    });
    const makeBearoffMeta = (loaded: boolean): BepEngineMetadata => {
      const baseResult = analysisResult();
      const bearoff = loaded
        ? BEP_GNUBG_BEAROFF_DATABASE_ID
        : BEP_GNUBG_BEAROFF_HEURISTIC_ID;
      return {
        ...GNUBG_ENGINE_METADATA,
        capabilities: {
          ...GNUBG_ENGINE_METADATA.capabilities,
          analysis: {
            ...GNUBG_ENGINE_METADATA.capabilities.analysis!,
            methods: ["analyze-checker", "analyze-cube", "load-bearoff"],
            quickProvenance: { ...baseResult.provenance, bearoff },
            bearoffDatabases: {
              id: BEP_GNUBG_BEAROFF_DATABASE_ID,
              loaded,
              approximateDownloadBytes: 8_296_036,
              approximateTransferBytes: 6_806_598,
              oneSidedSha256: "a".repeat(64),
              twoSidedSha256: "b".repeat(64),
            },
          },
        },
      };
    };
    const runtime1 = await completeHello(conn2, makeBearoffMeta(false));
    expect(runtime1.preloadBearoff).toBeUndefined();

    // Serializes concurrent computation while load-bearoff is in flight.
    const loadReq = loadMessage("request:bearoff:load");
    conn2.hostPort.postMessage(loadReq);
    await vi.waitFor(() => expect(runtime1.request).toHaveBeenCalledWith(loadReq));
    const concurrentChoose = createChooseMessage("request:choose:busy");
    conn2.hostPort.postMessage(concurrentChoose);
    await vi.waitFor(() =>
      expect(conn2.received).toContainEqual(
        expect.objectContaining({
          requestId: concurrentChoose.requestId,
          error: expect.objectContaining({ code: "busy" }),
        }),
      ),
    );

    // Rejects uncorrelated load-bearoff result (mismatched buildId) and resets runtime.
    const validLoadReq = loadMessage("request:bearoff:valid");
    runtime1.handlers.onResult(loadReq.requestId, "load-bearoff", {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      loaded: true,
      elapsedMs: 12,
      metadata: { ...makeBearoffMeta(true), buildId: "wrong-build" },
    });
    await vi.waitFor(() =>
      expect(conn2.received).toContainEqual(
        expect.objectContaining({
          requestId: loadReq.requestId,
          error: expect.objectContaining({ code: "internal-error" }),
        }),
      ),
    );
    expect(runtime1.dispose).toHaveBeenCalledOnce();

    // Valid load-bearoff on a clean runtime refreshes metadata and arms preloadBearoff.
    conn2.hostPort.postMessage(validLoadReq);
    const runtime2 = await getRuntime(1);
    expect(runtime2.preloadBearoff).toBeUndefined();
    await vi.waitFor(() => expect(runtime2.request).toHaveBeenCalledWith(validLoadReq));
    runtime2.handlers.onResult(validLoadReq.requestId, "load-bearoff", {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      loaded: true,
      elapsedMs: 25,
      metadata: makeBearoffMeta(true),
    });
    await vi.waitFor(() =>
      expect(conn2.received).toContainEqual(
        expect.objectContaining({
          kind: "bep.result",
          requestId: validLoadReq.requestId,
        }),
      ),
    );

    // Crash the active worker runtime; the replacement runtime must preload bearoff DBs.
    runtime2.handlers.onFatal(new Error("simulated crash"));
    const afterCrash = createAnalysisMessage("request:after-crash");
    conn2.hostPort.postMessage(afterCrash);
    const runtime3 = await getRuntime(2);
    expect(runtime3).not.toBe(runtime2);
    expect(runtime3.preloadBearoff).toBe(BEP_GNUBG_BEAROFF_DATABASE_ID);
    await vi.waitFor(() => expect(runtime3.request).toHaveBeenCalledWith(afterCrash));

    // Heuristic provenance result must be rejected now that controller metadata expects DB provenance.
    runtime3.handlers.onResult(afterCrash.requestId, "analyze-checker", analysisResult());
    await vi.waitFor(() =>
      expect(conn2.received).toContainEqual(
        expect.objectContaining({
          requestId: afterCrash.requestId,
          error: expect.objectContaining({ code: "internal-error" }),
        }),
      ),
    );

    // Matching bearoff DB provenance result succeeds.
    const dbAnalysis = createAnalysisMessage("request:db-analysis");
    conn2.hostPort.postMessage(dbAnalysis);
    await vi.waitFor(() => expect(runtime3.request).toHaveBeenCalledWith(dbAnalysis));
    const dbResult = analysisResult();
    runtime3.handlers.onResult(dbAnalysis.requestId, "analyze-checker", {
      ...dbResult,
      provenance: {
        ...dbResult.provenance,
        bearoff: BEP_GNUBG_BEAROFF_DATABASE_ID,
      },
    });
    await vi.waitFor(() =>
      expect(conn2.received).toContainEqual(
        expect.objectContaining({
          kind: "bep.result",
          requestId: dbAnalysis.requestId,
        }),
      ),
    );
  });

  it("recovers to heuristic mode when a replacement worker's bearoff preload fails non-fatally", async () => {
    const connection = connectController();
    const makeBearoffMeta = (loaded: boolean): BepEngineMetadata => {
      const baseResult = analysisResult();
      const bearoff = loaded
        ? BEP_GNUBG_BEAROFF_DATABASE_ID
        : BEP_GNUBG_BEAROFF_HEURISTIC_ID;
      return {
        ...GNUBG_ENGINE_METADATA,
        capabilities: {
          ...GNUBG_ENGINE_METADATA.capabilities,
          analysis: {
            ...GNUBG_ENGINE_METADATA.capabilities.analysis!,
            methods: ["analyze-checker", "analyze-cube", "load-bearoff"],
            quickProvenance: { ...baseResult.provenance, bearoff },
            bearoffDatabases: {
              id: BEP_GNUBG_BEAROFF_DATABASE_ID,
              loaded,
              approximateDownloadBytes: 8_296_036,
              approximateTransferBytes: 6_806_598,
              oneSidedSha256: "a".repeat(64),
              twoSidedSha256: "b".repeat(64),
            },
          },
        },
      };
    };
    const runtime1 = await completeHello(connection, makeBearoffMeta(false));

    // Load bearoff DBs so the controller arms preloadBearoff.
    const loadReq: BepRequestMessage<"load-bearoff"> = {
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: NONCE,
      kind: "bep.request",
      requestId: "request:bearoff:ok",
      method: "load-bearoff",
      payload: {
        schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
        database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      },
    };
    connection.hostPort.postMessage(loadReq);
    await vi.waitFor(() => expect(runtime1.request).toHaveBeenCalledWith(loadReq));
    runtime1.handlers.onResult(loadReq.requestId, "load-bearoff", {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      loaded: true,
      elapsedMs: 10,
      metadata: makeBearoffMeta(true),
    });
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({ kind: "bep.result", requestId: loadReq.requestId }),
      ),
    );

    // Crash the runtime and simulate a replacement worker whose bearoff preload fails offline.
    runtime1.handlers.onFatal(new Error("crash"));
    const startup = createDeferred();
    runtimeHarness.startFactory = () => startup.promise;

    const triggeredAnalysis = createAnalysisMessage("request:trigger-preload-fail");
    connection.hostPort.postMessage(triggeredAnalysis);
    const runtime2 = await getRuntime(1);
    expect(runtime2.preloadBearoff).toBe(BEP_GNUBG_BEAROFF_DATABASE_ID);

    runtime2.handlers.onBearoffPreloadFailed?.({
      code: "asset-load-failed",
      message: "Could not download GNUbg bearoff databases",
      retryable: true,
    });
    startup.resolve();

    // Only the triggering analysis fails retryably; the worker stays alive in heuristic mode.
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: triggeredAnalysis.requestId,
          error: expect.objectContaining({
            code: "asset-load-failed",
            retryable: true,
            details: { bearoffDowngraded: true },
          }),
        }),
      ),
    );
    expect(runtime2.request).not.toHaveBeenCalledWith(triggeredAnalysis);
    expect(runtime2.dispose).not.toHaveBeenCalled();

    // Subsequent gameplay AND heuristic analysis both succeed on the same healthy worker!
    const chooseReq = createChooseMessage("request:choose-after-fallback");
    connection.hostPort.postMessage(chooseReq);
    await vi.waitFor(() => expect(runtime2.request).toHaveBeenCalledWith(chooseReq));
    runtime2.handlers.onResult(chooseReq.requestId, "choose-turn", {
      positionRevision: chooseReq.payload.position.revision,
      chosenTurnId: "turn:first",
      stats: { elapsedMs: 1, completed: true },
    });
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({ kind: "bep.result", requestId: chooseReq.requestId }),
      ),
    );

    const heuristicAnalysis = createAnalysisMessage("request:heuristic-after-fallback");
    connection.hostPort.postMessage(heuristicAnalysis);
    await vi.waitFor(() => expect(runtime2.request).toHaveBeenCalledWith(heuristicAnalysis));
    runtime2.handlers.onResult(heuristicAnalysis.requestId, "analyze-checker", analysisResult());
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({ kind: "bep.result", requestId: heuristicAnalysis.requestId }),
      ),
    );
  });

  it("defers bearoff downgrade notification until the next analysis when gameplay triggers a failed preload", async () => {
    const connection = connectController();
    const baseResult = analysisResult();
    const makeBearoffMeta = (loaded: boolean): BepEngineMetadata => ({
      ...GNUBG_ENGINE_METADATA,
      capabilities: {
        ...GNUBG_ENGINE_METADATA.capabilities,
        analysis: {
          ...GNUBG_ENGINE_METADATA.capabilities.analysis!,
          methods: ["analyze-checker", "analyze-cube", "load-bearoff"],
          quickProvenance: {
            ...baseResult.provenance,
            bearoff: loaded
              ? BEP_GNUBG_BEAROFF_DATABASE_ID
              : BEP_GNUBG_BEAROFF_HEURISTIC_ID,
          },
          bearoffDatabases: {
            id: BEP_GNUBG_BEAROFF_DATABASE_ID,
            loaded,
            approximateDownloadBytes: 8_296_036,
            oneSidedSha256: "a".repeat(64),
            twoSidedSha256: "b".repeat(64),
          },
        },
      },
    });
    const runtime1 = await completeHello(connection, makeBearoffMeta(false));
    const loadReq: BepRequestMessage<"load-bearoff"> = {
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: NONCE,
      kind: "bep.request",
      requestId: "request:bearoff:mixed",
      method: "load-bearoff",
      payload: {
        schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
        database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      },
    };
    connection.hostPort.postMessage(loadReq);
    await vi.waitFor(() => expect(runtime1.request).toHaveBeenCalledWith(loadReq));
    runtime1.handlers.onResult(loadReq.requestId, "load-bearoff", {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      loaded: true,
      elapsedMs: 10,
      metadata: makeBearoffMeta(true),
    });
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({ kind: "bep.result", requestId: loadReq.requestId }),
      ),
    );

    // Gameplay triggers replacement worker startup; preload fails non-fatally.
    runtime1.handlers.onFatal(new Error("crash"));
    const startup = createDeferred();
    runtimeHarness.startFactory = () => startup.promise;

    const chooseTrigger = createChooseMessage("request:choose-trigger");
    connection.hostPort.postMessage(chooseTrigger);
    const runtime2 = await getRuntime(1);
    runtime2.handlers.onBearoffPreloadFailed?.({
      code: "asset-load-failed",
      message: "offline",
      retryable: true,
    });
    startup.resolve();
    await vi.waitFor(() => expect(runtime2.request).toHaveBeenCalledWith(chooseTrigger));
    runtime2.handlers.onResult(chooseTrigger.requestId, "choose-turn", {
      positionRevision: chooseTrigger.payload.position.revision,
      chosenTurnId: "turn:first",
      stats: { elapsedMs: 1, completed: true },
    });
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({ kind: "bep.result", requestId: chooseTrigger.requestId }),
      ),
    );

    // First subsequent analysis gets the deferred downgrade error before dispatch,
    // instead of returning heuristic provenance behind the host's back.
    const nextAnalysis = createAnalysisMessage("request:deferred-downgrade");
    connection.hostPort.postMessage(nextAnalysis);
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: nextAnalysis.requestId,
          error: expect.objectContaining({
            code: "asset-load-failed",
            retryable: true,
            details: { bearoffDowngraded: true },
          }),
        }),
      ),
    );
    expect(runtime2.request).not.toHaveBeenCalledWith(nextAnalysis);

    // After hello refreshes metadata, analysis runs in heuristic mode without stale downgrade error.
    const helloRefresh = createHelloMessage("request:hello:refresh");
    connection.hostPort.postMessage(helloRefresh);
    await vi.waitFor(() => expect(runtime2.request).toHaveBeenCalledWith(helloRefresh));
    runtime2.handlers.onResult(helloRefresh.requestId, "hello", {
      selectedProtocolVersion: 1,
      metadata: makeBearoffMeta(false),
    });
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({ kind: "bep.result", requestId: helloRefresh.requestId }),
      ),
    );
    const resumedAnalysis = createAnalysisMessage("request:heuristic-resumed");
    connection.hostPort.postMessage(resumedAnalysis);
    await vi.waitFor(() => expect(runtime2.request).toHaveBeenCalledWith(resumedAnalysis));
    runtime2.handlers.onResult(resumedAnalysis.requestId, "analyze-checker", analysisResult());
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({ kind: "bep.result", requestId: resumedAnalysis.requestId }),
      ),
    );
  });

  it("clears preloadBearoff after a startup timeout so later requests boot heuristic cleanly", async () => {
    const connection = connectController();
    const baseResult = analysisResult();
    const makeBearoffMeta = (loaded: boolean): BepEngineMetadata => ({
      ...GNUBG_ENGINE_METADATA,
      capabilities: {
        ...GNUBG_ENGINE_METADATA.capabilities,
        analysis: {
          ...GNUBG_ENGINE_METADATA.capabilities.analysis!,
          methods: ["analyze-checker", "analyze-cube", "load-bearoff"],
          quickProvenance: {
            ...baseResult.provenance,
            bearoff: loaded
              ? BEP_GNUBG_BEAROFF_DATABASE_ID
              : BEP_GNUBG_BEAROFF_HEURISTIC_ID,
          },
          bearoffDatabases: {
            id: BEP_GNUBG_BEAROFF_DATABASE_ID,
            loaded,
            approximateDownloadBytes: 8_296_036,
            oneSidedSha256: "a".repeat(64),
            twoSidedSha256: "b".repeat(64),
          },
        },
      },
    });
    const runtime1 = await completeHello(connection, makeBearoffMeta(false));
    const loadReq: BepRequestMessage<"load-bearoff"> = {
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: NONCE,
      kind: "bep.request",
      requestId: "request:bearoff:arm",
      method: "load-bearoff",
      payload: {
        schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
        database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      },
    };
    connection.hostPort.postMessage(loadReq);
    await vi.waitFor(() => expect(runtime1.request).toHaveBeenCalledWith(loadReq));
    runtime1.handlers.onResult(loadReq.requestId, "load-bearoff", {
      schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
      database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      loaded: true,
      elapsedMs: 10,
      metadata: makeBearoffMeta(true),
    });
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({ kind: "bep.result", requestId: loadReq.requestId }),
      ),
    );

    // Crash runtime and fail the replacement preload startup with timeout.
    runtime1.handlers.onFatal(new Error("crash"));
    runtimeHarness.startFactory = () =>
      Promise.reject(
        new WorkerRuntimeStartupError({
          code: "timeout",
          message: "Timed out initializing the capsule Worker",
          retryable: true,
        }),
      );
    const timedOutReq = createAnalysisMessage("request:preload-timeout");
    connection.hostPort.postMessage(timedOutReq);
    const runtime2 = await getRuntime(1);
    expect(runtime2.preloadBearoff).toBe(BEP_GNUBG_BEAROFF_DATABASE_ID);
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({
          kind: "bep.error",
          requestId: timedOutReq.requestId,
          error: expect.objectContaining({
            code: "timeout",
            retryable: true,
            details: { bearoffDowngraded: true },
          }),
        }),
      ),
    );

    // Next request must start cleanly without preloadBearoff and accept heuristic results.
    runtimeHarness.startFactory = () => Promise.resolve();
    const recoveryReq = createAnalysisMessage("request:after-preload-timeout");
    connection.hostPort.postMessage(recoveryReq);
    const runtime3 = await getRuntime(2);
    expect(runtime3.preloadBearoff).toBeUndefined();
    await vi.waitFor(() => expect(runtime3.request).toHaveBeenCalledWith(recoveryReq));
    runtime3.handlers.onResult(recoveryReq.requestId, "analyze-checker", analysisResult());
    await vi.waitFor(() =>
      expect(connection.received).toContainEqual(
        expect.objectContaining({ kind: "bep.result", requestId: recoveryReq.requestId }),
      ),
    );
  });
});
