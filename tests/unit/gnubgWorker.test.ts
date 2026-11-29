import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BEP_ANALYSIS_SCHEMA_VERSION,
  BEP_GNUBG_BEAROFF_DATABASE_ID,
  type BepEngineError,
} from "../../src/protocol/types";
import type { CapsuleToWorkerMessage } from "../../src/worker/messages";
import { createChooseRequest } from "./fixtures";

const ASSETS = {
  moduleUrl: "http://localhost:4174/engine/gnubg-wasm.mjs",
  wasmUrl: "http://localhost:4174/engine/gnubg-wasm.wasm",
  dataUrl: "http://localhost:4174/engine/gnubg-wasm.data",
};

const engineHarness = vi.hoisted(() => ({
  create: vi.fn(),
}));

vi.mock("../../src/worker/gnubgEngine", () => {
  class GnubgEngineError extends Error {
    public constructor(
      public readonly bepError: BepEngineError,
      public readonly fatal: boolean,
    ) {
      super(bepError.message);
    }
  }

  return {
    GnubgEngine: class {
      public static readonly create = engineHarness.create;
    },
    GnubgEngineError,
  };
});

function createDeferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

interface WorkerHarness {
  readonly postMessage: ReturnType<typeof vi.fn>;
  readonly close: ReturnType<typeof vi.fn>;
  readonly dispatchMessage: (
    message: CapsuleToWorkerMessage,
  ) => void;
}

async function createWorkerHarness(
  configure?: () => void | Promise<void>,
): Promise<WorkerHarness> {
  let handleMessage:
    | ((event: MessageEvent<CapsuleToWorkerMessage>) => void)
    | null = null;
  const postMessage = vi.fn();
  const close = vi.fn();
  vi.stubGlobal(
    "addEventListener",
    vi.fn(
      (
        type: string,
        listener: (event: MessageEvent<CapsuleToWorkerMessage>) => void,
      ) => {
        if (type === "message") {
          handleMessage = listener;
        }
      },
    ),
  );
  vi.stubGlobal("postMessage", postMessage);
  vi.stubGlobal("close", close);

  vi.resetModules();
  await configure?.();
  await import("../../src/worker/gnubg.worker");
  expect(handleMessage).not.toBeNull();
  const dispatch = handleMessage as unknown as (
    event: MessageEvent<CapsuleToWorkerMessage>,
  ) => void;

  return {
    postMessage,
    close,
    dispatchMessage: (message) => {
      dispatch({ data: message } as MessageEvent<CapsuleToWorkerMessage>);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("GNUbg compute Worker", () => {
  it("reports ready only after initialization and treats an unexpected trap as fatal", async () => {
    let handleMessage:
      | ((event: MessageEvent<CapsuleToWorkerMessage>) => void)
      | null = null;
    const postMessage = vi.fn();
    const close = vi.fn();
    vi.stubGlobal(
      "addEventListener",
      vi.fn(
        (
          type: string,
          listener: (event: MessageEvent<CapsuleToWorkerMessage>) => void,
        ) => {
          if (type === "message") {
            handleMessage = listener;
          }
        },
      ),
    );
    vi.stubGlobal("postMessage", postMessage);
    vi.stubGlobal("close", close);

    const initialization = createDeferred<{
      readonly hello: ReturnType<typeof vi.fn>;
      readonly chooseTurn: ReturnType<typeof vi.fn>;
      readonly decideCube: ReturnType<typeof vi.fn>;
      readonly dispose: ReturnType<typeof vi.fn>;
    }>();
    const fakeEngine = {
      hello: vi.fn(),
      chooseTurn: vi.fn(() => {
        throw new Error("fatal evaluator trap");
      }),
      decideCube: vi.fn(),
      dispose: vi.fn(),
    };
    engineHarness.create.mockReturnValueOnce(initialization.promise);

    vi.resetModules();
    await import("../../src/worker/gnubg.worker");
    expect(handleMessage).not.toBeNull();
    const dispatchMessage = handleMessage as unknown as (
      event: MessageEvent<CapsuleToWorkerMessage>,
    ) => void;

    dispatchMessage({
      data: { kind: "capsule.worker-initialize", assets: ASSETS },
    } as MessageEvent<CapsuleToWorkerMessage>);
    await Promise.resolve();
    expect(engineHarness.create).toHaveBeenCalledWith(ASSETS);
    expect(postMessage).not.toHaveBeenCalledWith({
      kind: "capsule.worker-ready",
    });

    initialization.resolve(fakeEngine);
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        kind: "capsule.worker-ready",
      }),
    );

    dispatchMessage({
      data: {
        kind: "capsule.worker-request",
        requestId: "request:fatal",
        method: "choose-turn",
        payload: createChooseRequest(),
      },
    } as MessageEvent<CapsuleToWorkerMessage>);

    expect(postMessage).toHaveBeenCalledWith({
      kind: "capsule.worker-fatal",
      message: "fatal evaluator trap",
    });
    expect(fakeEngine.dispose).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("preserves a structured GNUbg initialization error and closes without reporting ready", async () => {
    const engineError: BepEngineError = {
      code: "version-mismatch",
      message: `GNUbg\u0000 ABI\n${"x".repeat(600)}`,
      retryable: false,
      details: { wasmStatus: 9 },
    };
    const harness = await createWorkerHarness(async () => {
      const { GnubgEngineError } = await import(
        "../../src/worker/gnubgEngine"
      );
      engineHarness.create.mockRejectedValueOnce(
        new GnubgEngineError(engineError, true),
      );
    });

    harness.dispatchMessage({
      kind: "capsule.worker-initialize",
      assets: ASSETS,
    });

    await vi.waitFor(() =>
      expect(harness.postMessage).toHaveBeenCalledWith({
        kind: "capsule.worker-startup-error",
        error: {
          ...engineError,
          message: expect.any(String),
        },
      }),
    );
    const startupMessage = harness.postMessage.mock.calls
      .map(([message]) => message as { readonly kind?: string; readonly error?: BepEngineError })
      .find(({ kind }) => kind === "capsule.worker-startup-error");
    const sanitizedMessage = startupMessage?.error?.message;
    expect(sanitizedMessage).toHaveLength(512);
    expect(sanitizedMessage).toMatch(/^GNUbg {2}ABI /u);
    expect(sanitizedMessage).not.toContain("\u0000");
    expect(sanitizedMessage).not.toContain("\n");
    expect(harness.postMessage).not.toHaveBeenCalledWith({
      kind: "capsule.worker-ready",
    });
    expect(harness.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "capsule.worker-fatal" }),
    );
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it("maps an unexpected initialization exception to a retryable engine crash", async () => {
    const harness = await createWorkerHarness(() => {
      engineHarness.create.mockRejectedValueOnce(
        new Error("unexpected\u0007 initialization"),
      );
    });

    harness.dispatchMessage({
      kind: "capsule.worker-initialize",
      assets: ASSETS,
    });

    await vi.waitFor(() =>
      expect(harness.postMessage).toHaveBeenCalledWith({
        kind: "capsule.worker-startup-error",
        error: {
          code: "engine-crash",
          message: "unexpected  initialization",
          retryable: true,
        },
      }),
    );
    expect(harness.postMessage).not.toHaveBeenCalledWith({
      kind: "capsule.worker-ready",
    });
    expect(harness.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "capsule.worker-fatal" }),
    );
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it("handles async load-bearoff success, non-fatal error, cancellation, and startup preloadBearoff", async () => {
    const loadDeferred = createDeferred<{
      readonly schemaVersion: 1;
      readonly database: typeof BEP_GNUBG_BEAROFF_DATABASE_ID;
      readonly loaded: true;
      readonly elapsedMs: number;
      readonly metadata: unknown;
    }>();
    let capturedSignal: AbortSignal | undefined;
    const fakeEngine = {
      hello: vi.fn(),
      chooseTurn: vi.fn(),
      decideCube: vi.fn(),
      analyzeChecker: vi.fn(),
      analyzeCube: vi.fn(),
      loadBearoff: vi.fn((_req: unknown, _startedAt: number, signal?: AbortSignal) => {
        capturedSignal = signal;
        return loadDeferred.promise;
      }),
      dispose: vi.fn(),
    };
    const harness = await createWorkerHarness(() => {
      engineHarness.create.mockResolvedValueOnce(fakeEngine);
    });

    harness.dispatchMessage({
      kind: "capsule.worker-initialize",
      assets: ASSETS,
    });
    await vi.waitFor(() =>
      expect(harness.postMessage).toHaveBeenCalledWith({
        kind: "capsule.worker-ready",
      }),
    );

    // Cancelling an in-flight load-bearoff aborts its signal and suppresses late replies.
    harness.dispatchMessage({
      kind: "capsule.worker-request",
      requestId: "req:bearoff:cancel",
      method: "load-bearoff",
      payload: {
        schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
        database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      },
    });
    await vi.waitFor(() => expect(fakeEngine.loadBearoff).toHaveBeenCalledTimes(1));
    expect(capturedSignal?.aborted).toBe(false);

    harness.dispatchMessage({
      kind: "capsule.worker-cancel",
      requestId: "req:bearoff:cancel",
    });
    expect(capturedSignal?.aborted).toBe(true);
    loadDeferred.resolve({
      schemaVersion: 1,
      database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      loaded: true,
      elapsedMs: 5,
      metadata: {},
    });
    await Promise.resolve();
    expect(harness.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "req:bearoff:cancel" }),
    );

    // Non-fatal load-bearoff error returns capsule.worker-error without closing the worker.
    const { GnubgEngineError } = await import("../../src/worker/gnubgEngine");
    fakeEngine.loadBearoff.mockRejectedValueOnce(
      new GnubgEngineError(
        {
          code: "asset-load-failed",
          message: "offline",
          retryable: true,
        },
        false,
      ),
    );
    harness.dispatchMessage({
      kind: "capsule.worker-request",
      requestId: "req:bearoff:fail",
      method: "load-bearoff",
      payload: {
        schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
        database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      },
    });
    await vi.waitFor(() =>
      expect(harness.postMessage).toHaveBeenCalledWith({
        kind: "capsule.worker-error",
        requestId: "req:bearoff:fail",
        method: "load-bearoff",
        error: {
          code: "asset-load-failed",
          message: "offline",
          retryable: true,
        },
      }),
    );
    expect(harness.close).not.toHaveBeenCalled();

    // Startup preloadBearoff invokes loadBearoff before posting capsule.worker-ready.
    const preloadEngine = {
      ...fakeEngine,
      loadBearoff: vi.fn().mockResolvedValueOnce({
        schemaVersion: 1,
        database: BEP_GNUBG_BEAROFF_DATABASE_ID,
        loaded: true,
        elapsedMs: 1,
        metadata: {},
      }),
      dispose: vi.fn(),
    };
    const harness2 = await createWorkerHarness(() => {
      engineHarness.create.mockResolvedValueOnce(preloadEngine);
    });
    harness2.dispatchMessage({
      kind: "capsule.worker-initialize",
      assets: ASSETS,
      preloadBearoff: BEP_GNUBG_BEAROFF_DATABASE_ID,
    });
    await vi.waitFor(() =>
      expect(harness2.postMessage).toHaveBeenCalledWith({
        kind: "capsule.worker-ready",
      }),
    );
    expect(preloadEngine.loadBearoff).toHaveBeenCalledWith(
      {
        schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
        database: BEP_GNUBG_BEAROFF_DATABASE_ID,
      },
      expect.any(Number),
      expect.any(AbortSignal),
    );
  });

  it("stays ready in heuristic mode and reports bearoffPreloadError when preload fails or times out", async () => {
    const { GnubgEngineError } = await import("../../src/worker/gnubgEngine");
    const fallbackEngine = {
      hello: vi.fn(),
      chooseTurn: vi.fn(() => ({
        positionRevision: "pos:1",
        chosenTurnId: "turn:first",
        stats: { elapsedMs: 1, completed: true },
      })),
      decideCube: vi.fn(),
      analyzeChecker: vi.fn(),
      analyzeCube: vi.fn(),
      loadBearoff: vi.fn().mockRejectedValueOnce(
        new GnubgEngineError(
          {
            code: "asset-load-failed",
            message: "CDN unreachable",
            retryable: true,
          },
          false,
        ),
      ),
      dispose: vi.fn(),
    };
    const harness = await createWorkerHarness(() => {
      engineHarness.create.mockResolvedValueOnce(fallbackEngine);
    });
    harness.dispatchMessage({
      kind: "capsule.worker-initialize",
      assets: ASSETS,
      preloadBearoff: BEP_GNUBG_BEAROFF_DATABASE_ID,
    });
    await vi.waitFor(() =>
      expect(harness.postMessage).toHaveBeenCalledWith({
        kind: "capsule.worker-ready",
        bearoffPreloadError: {
          code: "asset-load-failed",
          message: "CDN unreachable",
          retryable: true,
          details: { bearoffDowngraded: true },
        },
      }),
    );
    expect(fallbackEngine.dispose).not.toHaveBeenCalled();
    expect(harness.close).not.toHaveBeenCalled();

    // The worker still serves gameplay cleanly after a failed bearoff preload.
    harness.dispatchMessage({
      kind: "capsule.worker-request",
      requestId: "req:choose-after-preload-fail",
      method: "choose-turn",
      payload: createChooseRequest(),
    });
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "capsule.worker-result",
        requestId: "req:choose-after-preload-fail",
        method: "choose-turn",
      }),
    );

    // Preload timeout aborts the signal and reports bearoffPreloadError with code=timeout.
    vi.useFakeTimers();
    try {
      const timeoutEngine = {
        ...fallbackEngine,
        loadBearoff: vi.fn(
          (_req: unknown, _startedAt: number, signal?: AbortSignal) =>
            new Promise((_resolve, reject) => {
              signal?.addEventListener("abort", () => {
                reject(
                  new GnubgEngineError(
                    {
                      code: "timeout",
                      message: "Downloading GNUbg bearoff databases timed out",
                      retryable: true,
                    },
                    false,
                  ),
                );
              });
            }),
        ),
        dispose: vi.fn(),
      };
      const harnessTimeout = await createWorkerHarness(() => {
        engineHarness.create.mockResolvedValueOnce(timeoutEngine);
      });
      harnessTimeout.dispatchMessage({
        kind: "capsule.worker-initialize",
        assets: ASSETS,
        preloadBearoff: BEP_GNUBG_BEAROFF_DATABASE_ID,
      });
      await vi.advanceTimersByTimeAsync(115_001);
      expect(harnessTimeout.postMessage).toHaveBeenCalledWith({
        kind: "capsule.worker-ready",
        bearoffPreloadError: {
          code: "timeout",
          message: "Downloading GNUbg bearoff databases timed out",
          retryable: true,
          details: { bearoffDowngraded: true },
        },
      });
      expect(timeoutEngine.dispose).not.toHaveBeenCalled();
      expect(harnessTimeout.close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
