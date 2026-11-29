/// <reference lib="webworker" />

/* SPDX-License-Identifier: GPL-3.0-or-later */

import {
  BEP_ANALYSIS_SCHEMA_VERSION,
  type BepEngineError,
  type BepMethod,
} from "../protocol/types";
import {
  GnubgEngine,
  GnubgEngineError,
} from "./gnubgEngine";
import type {
  CapsuleToWorkerMessage,
  CapsuleWorkerError,
  CapsuleWorkerFatal,
  CapsuleWorkerRequest,
  CapsuleWorkerResult,
  CapsuleWorkerStartupError,
} from "./messages";

type WorkerState =
  | "waiting"
  | "initializing"
  | "ready"
  | "failed"
  | "disposed";

const BEAROFF_FETCH_TIMEOUT_MS = 115_000;
const workerScope = globalThis as unknown as DedicatedWorkerGlobalScope;
const cancelledRequests = new Set<string>();
const bearoffAbortControllers = new Map<string, AbortController>();
let initAbortController: AbortController | null = null;
let engine: GnubgEngine | null = null;
let state: WorkerState = "waiting";

function isDisposed(): boolean {
  return state === "disposed";
}

function safeMessage(error: unknown, fallback: string): string {
  const candidate =
    error instanceof GnubgEngineError
      ? error.bepError.message
      : error instanceof Error
        ? error.message
        : fallback;
  const sanitized = Array.from(candidate, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)
      ? " "
      : character;
  })
    .join("")
    .trim()
    .slice(0, 512);
  return sanitized || fallback;
}

function safeEngineError(error: BepEngineError): BepEngineError {
  return {
    ...error,
    message: safeMessage(
      new Error(error.message),
      "GNU Backgammon initialization failed",
    ),
  };
}

function postRequestError(
  requestId: string,
  method: BepMethod,
  error: BepEngineError,
): void {
  const message: CapsuleWorkerError = {
    kind: "capsule.worker-error",
    requestId,
    method,
    error,
  };
  workerScope.postMessage(message);
}

function releaseEngine(): void {
  const activeEngine = engine;
  engine = null;
  if (activeEngine) {
    try {
      activeEngine.dispose();
    } catch {
      // A terminal Worker is the recovery boundary even if native cleanup
      // itself traps after a fatal engine failure.
    }
  }
}

function disposeWorker(): void {
  if (state === "disposed") {
    return;
  }
  state = "disposed";
  initAbortController?.abort();
  initAbortController = null;
  for (const controller of bearoffAbortControllers.values()) {
    controller.abort();
  }
  bearoffAbortControllers.clear();
  cancelledRequests.clear();
  releaseEngine();
  workerScope.close();
}

function failWorker(error: unknown): void {
  if (state === "disposed") {
    return;
  }
  const message: CapsuleWorkerFatal = {
    kind: "capsule.worker-fatal",
    message: safeMessage(error, "GNU Backgammon Worker failed"),
  };
  workerScope.postMessage(message);
  disposeWorker();
}

async function initialize(
  message: Extract<CapsuleToWorkerMessage, {
    readonly kind: "capsule.worker-initialize";
  }>,
): Promise<void> {
  if (state !== "waiting") {
    failWorker(new Error("GNU Backgammon Worker was initialized more than once"));
    return;
  }
  state = "initializing";

  try {
    const created = await GnubgEngine.create(message.assets);
    if (isDisposed()) {
      created.dispose();
      return;
    }
    let bearoffPreloadError: BepEngineError | undefined;
    if (message.preloadBearoff) {
      const controller = new AbortController();
      initAbortController = controller;
      const timeoutId = globalThis.setTimeout(() => {
        controller.abort();
      }, BEAROFF_FETCH_TIMEOUT_MS);
      try {
        await created.loadBearoff(
          {
            schemaVersion: BEP_ANALYSIS_SCHEMA_VERSION,
            database: message.preloadBearoff,
          },
          performance.now(),
          controller.signal,
        );
      } catch (preloadError) {
        if (preloadError instanceof GnubgEngineError && !preloadError.fatal) {
          // Keep the worker usable in heuristic mode instead of wedging startup.
          const sanitized = safeEngineError(preloadError.bepError);
          bearoffPreloadError = {
            ...sanitized,
            details: {
              ...(sanitized.details ?? {}),
              bearoffDowngraded: true,
            },
          };
        } else {
          created.dispose();
          throw preloadError;
        }
      } finally {
        globalThis.clearTimeout(timeoutId);
        if (initAbortController === controller) {
          initAbortController = null;
        }
      }
      if (isDisposed()) {
        created.dispose();
        return;
      }
    }
    engine = created;
    state = "ready";
    workerScope.postMessage({
      kind: "capsule.worker-ready",
      ...(bearoffPreloadError ? { bearoffPreloadError } : {}),
    });
  } catch (error) {
    if (isDisposed()) {
      return;
    }
    state = "failed";
    const startupError: CapsuleWorkerStartupError = {
      kind: "capsule.worker-startup-error",
      error:
        error instanceof GnubgEngineError
          ? safeEngineError(error.bepError)
          : {
              code: "engine-crash",
              message: safeMessage(
                error,
                "GNU Backgammon initialization crashed",
              ),
              retryable: true,
            },
    };
    workerScope.postMessage(startupError);
    releaseEngine();
    workerScope.close();
  }
}

async function runAsyncLoadBearoff(
  message: Extract<CapsuleWorkerRequest, { readonly method: "load-bearoff" }>,
  activeEngine: GnubgEngine,
  startedAt: number,
): Promise<void> {
  const controller = new AbortController();
  bearoffAbortControllers.set(message.requestId, controller);
  const timeoutId = globalThis.setTimeout(() => {
    controller.abort();
  }, BEAROFF_FETCH_TIMEOUT_MS);
  try {
    const payload = await activeEngine.loadBearoff(
      message.payload,
      startedAt,
      controller.signal,
    );
    if (
      state === "ready" &&
      engine === activeEngine &&
      !cancelledRequests.delete(message.requestId)
    ) {
      const response: CapsuleWorkerResult = {
        kind: "capsule.worker-result",
        requestId: message.requestId,
        method: message.method,
        payload,
      };
      workerScope.postMessage(response);
    }
  } catch (error) {
    if (
      state !== "ready" ||
      engine !== activeEngine ||
      cancelledRequests.delete(message.requestId)
    ) {
      return;
    }
    if (error instanceof GnubgEngineError && !error.fatal) {
      postRequestError(message.requestId, message.method, error.bepError);
      return;
    }
    failWorker(error);
  } finally {
    globalThis.clearTimeout(timeoutId);
    bearoffAbortControllers.delete(message.requestId);
  }
}

function runRequest(message: CapsuleWorkerRequest): void {
  const activeEngine = engine;
  if (state !== "ready" || !activeEngine) {
    postRequestError(message.requestId, message.method, {
      code: "not-ready",
      message: "GNU Backgammon is not ready",
      retryable: true,
    });
    return;
  }
  if (cancelledRequests.delete(message.requestId)) {
    return;
  }

  const startedAt = performance.now();
  if (message.method === "load-bearoff") {
    void runAsyncLoadBearoff(message, activeEngine, startedAt);
    return;
  }
  try {
    let response: CapsuleWorkerResult;
    switch (message.method) {
      case "hello":
        response = {
          kind: "capsule.worker-result",
          requestId: message.requestId,
          method: message.method,
          payload: activeEngine.hello(message.payload),
        };
        break;
      case "choose-turn":
        response = {
          kind: "capsule.worker-result",
          requestId: message.requestId,
          method: message.method,
          payload: activeEngine.chooseTurn(message.payload, startedAt),
        };
        break;
      case "decide-cube":
        response = {
          kind: "capsule.worker-result",
          requestId: message.requestId,
          method: message.method,
          payload: activeEngine.decideCube(message.payload, startedAt),
        };
        break;
      case "analyze-checker":
        response = {
          kind: "capsule.worker-result",
          requestId: message.requestId,
          method: message.method,
          payload: activeEngine.analyzeChecker(message.payload, startedAt),
        };
        break;
      case "analyze-cube":
        response = { kind: "capsule.worker-result", requestId: message.requestId,
          method: message.method, payload: activeEngine.analyzeCube(message.payload, startedAt) };
        break;
    }
    if (
      state === "ready" &&
      !cancelledRequests.delete(message.requestId)
    ) {
      workerScope.postMessage(response);
    }
  } catch (error) {
    if (state !== "ready" || cancelledRequests.delete(message.requestId)) {
      return;
    }
    if (error instanceof GnubgEngineError && !error.fatal) {
      postRequestError(message.requestId, message.method, error.bepError);
      return;
    }
    failWorker(error);
  }
}

workerScope.addEventListener(
  "message",
  (event: MessageEvent<CapsuleToWorkerMessage>) => {
    const message = event.data;
    switch (message.kind) {
      case "capsule.worker-initialize":
        void initialize(message);
        break;
      case "capsule.worker-request":
        runRequest(message);
        break;
      case "capsule.worker-cancel":
        cancelledRequests.add(message.requestId);
        bearoffAbortControllers.get(message.requestId)?.abort();
        break;
      case "capsule.worker-dispose":
        disposeWorker();
        break;
    }
  },
);
