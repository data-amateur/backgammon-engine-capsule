import { getTrustedBootstrap } from "./bootstrap";
import {
  WorkerRuntime,
  WorkerRuntimeStartupError,
} from "./workerRuntime";
import {
  hasBepAnalysisCapability,
  hasBepBearoffCapability,
  bepCheckerAnalysisMatchesRequest,
  bepCubeAnalysisMatchesRequest,
  bepLoadBearoffMatchesRequest,
  isBepEngineToHostMessage,
  isBepHostToEngineMessage,
} from "../protocol/validation";
import {
  BEP_GNUBG_BEAROFF_HEURISTIC_ID,
  BEP_PROTOCOL,
  BEP_RUNTIME_LIMITS,
  BEP_VERSION,
  type BepBearoffId,
  type BepEngineError,
  type BepEngineMetadata,
  type BepEngineToHostMessage,
  type BepMethod,
  type BepRequestMessage,
} from "../protocol/types";
import type { GnubgAssetUrls } from "../worker/gnubgEngine";

export type CapsuleStatus =
  | "waiting"
  | "connected"
  | "initializing"
  | "ready"
  | "failed"
  | "disposed";

export interface CapsuleControllerOptions {
  readonly allowedParentOrigins: ReadonlySet<string>;
  readonly workerAssetUrl: string;
  readonly engineAssets: GnubgAssetUrls;
  readonly onStatusChange?: (status: CapsuleStatus, detail?: string) => void;
}

export class CapsuleController {
  private readonly allowedParentOrigins: ReadonlySet<string>;
  private readonly workerAssetUrl: string;
  private readonly engineAssets: GnubgAssetUrls;
  private readonly onStatusChange?: CapsuleControllerOptions["onStatusChange"];
  private connected = false;
  private disposed = false;
  private sessionNonce: string | null = null;
  private port: MessagePort | null = null;
  private runtime: WorkerRuntime | null = null;
  private runtimePromise: Promise<WorkerRuntime> | null = null;
  private metadata: BepEngineMetadata | null = null;
  private loadedBearoffDatabase: BepBearoffId | null = null;
  private bearoffDowngradePending: BepEngineError | null = null;
  private readonly activeRequests = new Map<string, BepRequestMessage>();
  private readonly requestTimeouts = new Map<
    string,
    ReturnType<typeof globalThis.setTimeout>
  >();

  public constructor(options: CapsuleControllerOptions) {
    this.allowedParentOrigins = options.allowedParentOrigins;
    this.workerAssetUrl = options.workerAssetUrl;
    this.engineAssets = options.engineAssets;
    this.onStatusChange = options.onStatusChange;
  }

  public start(): void {
    if (this.disposed) {
      throw new Error("Capsule controller is disposed");
    }
    window.addEventListener("message", this.handleBootstrapMessage);
    this.onStatusChange?.("waiting");
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    window.removeEventListener("message", this.handleBootstrapMessage);
    this.port?.removeEventListener("message", this.handlePortMessage);
    this.port?.removeEventListener("messageerror", this.handlePortMessageError);
    this.runtime?.dispose();
    this.runtime = null;
    this.runtimePromise = null;
    this.clearAllRequestTimeouts();
    this.activeRequests.clear();
    this.port?.close();
    this.port = null;
    this.onStatusChange?.("disposed");
  }

  private readonly handleBootstrapMessage = (event: MessageEvent<unknown>) => {
    const trusted = getTrustedBootstrap(event, {
      parentWindow: window.parent,
      allowedParentOrigins: this.allowedParentOrigins,
      alreadyConnected: this.connected,
    });
    if (!trusted || this.disposed) {
      return;
    }

    this.connected = true;
    window.removeEventListener("message", this.handleBootstrapMessage);
    this.sessionNonce = trusted.message.sessionNonce;
    this.port = trusted.port;
    this.port.addEventListener("message", this.handlePortMessage);
    this.port.addEventListener("messageerror", this.handlePortMessageError);
    this.port.start();
    this.onStatusChange?.("connected");
  };

  private readonly handlePortMessage = (event: MessageEvent<unknown>) => {
    if (
      this.disposed ||
      !this.sessionNonce ||
      !isBepHostToEngineMessage(event.data, {
        maxMessageBytes: BEP_RUNTIME_LIMITS.maxMessageBytes,
      }) ||
      event.data.sessionNonce !== this.sessionNonce
    ) {
      return;
    }

    if (event.data.kind === "bep.dispose") {
      this.dispose();
      return;
    }
    if (event.data.kind === "bep.cancel") {
      this.cancelRequest(event.data.requestId);
      return;
    }
    void this.handleRequest(event.data);
  };

  private readonly handlePortMessageError = () => {
    this.onStatusChange?.("failed", "Host sent an unreadable port message");
    this.dispose();
  };

  private async handleRequest(request: BepRequestMessage): Promise<void> {
    const analysisRequest =
      request.method === "analyze-checker" ||
      request.method === "analyze-cube" ||
      request.method === "load-bearoff";
    if (request.method === "analyze-checker" || request.method === "analyze-cube") {
      if (!this.metadata || !hasBepAnalysisCapability(
        this.metadata, request.method, request.payload.profile,
      )) {
        this.postError(request.requestId, request.method, {
          code: this.metadata ? "unsupported" : "not-ready",
          message: this.metadata ? "The requested analysis method or profile is unavailable" :
            "Complete the engine handshake before requesting analysis",
          retryable: false,
        });
        return;
      }
    } else if (request.method === "load-bearoff") {
      if (!this.metadata || !hasBepBearoffCapability(this.metadata)) {
        this.postError(request.requestId, request.method, {
          code: this.metadata ? "unsupported" : "not-ready",
          message: this.metadata
            ? "Optional bearoff databases are unavailable in this capsule"
            : "Complete the engine handshake before loading bearoff databases",
          retryable: false,
        });
        return;
      }
    }
    if (request.method !== "hello" && [...this.activeRequests.values()].some((active) =>
      active.method !== "hello" && (analysisRequest ||
        active.method === "analyze-checker" ||
        active.method === "analyze-cube" ||
        active.method === "load-bearoff"))) {
      this.postError(request.requestId, request.method, {
        code: "busy",
        message: "Only one evaluation may run while analysis is active",
        retryable: true,
      });
      return;
    }
    if (this.activeRequests.has(request.requestId)) {
      this.postError(request.requestId, request.method, {
        code: "busy",
        message: "A request with this ID is already active",
        retryable: false,
      });
      return;
    }

    if (
      (request.method === "analyze-checker" ||
        request.method === "analyze-cube") &&
      this.bearoffDowngradePending
    ) {
      const downgradeError = this.bearoffDowngradePending;
      this.bearoffDowngradePending = null;
      this.postError(request.requestId, request.method, downgradeError);
      return;
    }

    this.activeRequests.set(request.requestId, request);
    try {
      const runtime = await this.ensureRuntime();
      if (!this.activeRequests.has(request.requestId) || this.disposed) {
        return;
      }
      this.armRequestTimeout(runtime, request);
      runtime.request(request);
    } catch (error) {
      this.clearRequestTimeout(request.requestId);
      if (!this.activeRequests.delete(request.requestId)) {
        return;
      }
      const startupError =
        error instanceof WorkerRuntimeStartupError
          ? error.bepError
          : {
              code: "internal-error" as const,
              message: "Engine runtime failed unexpectedly during startup",
              retryable: false,
            };
      this.postError(request.requestId, request.method, startupError);
      this.onStatusChange?.("failed", startupError.message);
    }
  }

  private ensureRuntime(): Promise<WorkerRuntime> {
    if (this.runtime && this.runtimePromise) {
      return this.runtimePromise;
    }
    this.onStatusChange?.("initializing");
    const preloadedBearoff = this.loadedBearoffDatabase ?? undefined;
    const runtime = new WorkerRuntime(
      this.workerAssetUrl,
      this.engineAssets,
      {
        onResult: (requestId, method, payload) => {
          if (this.runtime === runtime) {
            this.handleWorkerResult(requestId, method, payload);
          }
        },
        onError: (requestId, method, error) => {
          if (
            this.runtime === runtime &&
            this.activeRequests.get(requestId)?.method === method &&
            this.activeRequests.delete(requestId)
          ) {
            this.clearRequestTimeout(requestId);
            this.postError(requestId, method, error);
          }
        },
        onBearoffPreloadFailed: (error) => {
          if (this.runtime === runtime) {
            this.handleBearoffPreloadFailed(error);
          }
        },
        onFatal: (error) => {
          this.handleWorkerFatal(runtime, error);
        },
      },
      preloadedBearoff,
    );
    this.runtime = runtime;
    this.runtimePromise = runtime
      .start()
      .then(() => {
        if (this.disposed) {
          throw new WorkerRuntimeStartupError({
            code: "disposed",
            message: "Capsule controller was disposed during startup",
            retryable: false,
          });
        }
        if (this.runtime !== runtime) {
          throw new WorkerRuntimeStartupError({
            code: "cancelled",
            message: "Worker runtime was superseded during startup",
            retryable: true,
          });
        }
        this.onStatusChange?.("ready");
        return runtime;
      })
      .catch((error: unknown) => {
        if (this.runtime === runtime) {
          this.runtime = null;
          this.runtimePromise = null;
          runtime.dispose();
          if (preloadedBearoff) {
            // Do not wedge subsequent requests in an endless preload failure loop.
            const startupErr =
              error instanceof WorkerRuntimeStartupError
                ? error.bepError
                : {
                    code: "asset-load-failed" as const,
                    message: "Bearoff database preload failed during worker startup",
                    retryable: true,
                  };
            const downgradedError: BepEngineError = {
              ...startupErr,
              details: { ...(startupErr.details ?? {}), bearoffDowngraded: true },
            };
            const notifiedWaitingAnalysis = [...this.activeRequests.values()].some(
              (req) =>
                req.method === "analyze-checker" || req.method === "analyze-cube",
            );
            this.resetMetadataBearoffToHeuristic();
            if (!notifiedWaitingAnalysis) {
              this.bearoffDowngradePending = downgradedError;
            } else {
              throw new WorkerRuntimeStartupError(downgradedError, error);
            }
          }
        }
        throw error;
      });
    return this.runtimePromise;
  }

  private resetMetadataBearoffToHeuristic(): void {
    this.loadedBearoffDatabase = null;
    const analysis = this.metadata?.capabilities.analysis;
    if (!this.metadata || !analysis) {
      return;
    }
    this.metadata = {
      ...this.metadata,
      capabilities: {
        ...this.metadata.capabilities,
        analysis: {
          ...analysis,
          ...(analysis.quickProvenance
            ? {
                quickProvenance: {
                  ...analysis.quickProvenance,
                  bearoff: BEP_GNUBG_BEAROFF_HEURISTIC_ID,
                },
              }
            : {}),
          ...(analysis.deepProvenance
            ? {
                deepProvenance: {
                  ...analysis.deepProvenance,
                  bearoff: BEP_GNUBG_BEAROFF_HEURISTIC_ID,
                },
              }
            : {}),
          ...(analysis.bearoffDatabases
            ? {
                bearoffDatabases: {
                  ...analysis.bearoffDatabases,
                  loaded: false,
                },
              }
            : {}),
        },
      },
    };
  }

  private handleBearoffPreloadFailed(error: BepEngineError): void {
    const downgradeError: BepEngineError = {
      ...error,
      details: { ...(error.details ?? {}), bearoffDowngraded: true },
    };
    this.resetMetadataBearoffToHeuristic();
    let notifiedAnalysis = false;
    for (const [requestId, request] of [...this.activeRequests]) {
      if (
        request.method === "analyze-checker" ||
        request.method === "analyze-cube"
      ) {
        notifiedAnalysis = true;
        this.clearRequestTimeout(requestId);
        this.activeRequests.delete(requestId);
        this.postError(requestId, request.method, downgradeError);
      }
    }
    this.bearoffDowngradePending = notifiedAnalysis ? null : downgradeError;
  }

  private cancelRequest(requestId: string): void {
    this.clearRequestTimeout(requestId);
    if (!this.activeRequests.delete(requestId)) {
      return;
    }

    const cancelledRuntime = this.runtime;
    if (!cancelledRuntime) {
      return;
    }
    this.runtime = null;
    this.runtimePromise = null;
    cancelledRuntime.cancel(requestId);

    const interruptedMessage =
      "Engine runtime restarted because another request was cancelled";
    for (const [activeId, request] of this.activeRequests) {
      this.clearRequestTimeout(activeId);
      this.postError(activeId, request.method, {
        code: "engine-crash",
        message: interruptedMessage,
        retryable: true,
      });
    }
    this.activeRequests.clear();
    if (!this.disposed) {
      this.onStatusChange?.("connected");
    }
  }

  private handleWorkerResult(
    requestId: string,
    method: BepMethod,
    payload: unknown,
  ): void {
    const activeRequest = this.activeRequests.get(requestId);
    if (!activeRequest || activeRequest.method !== method || !this.sessionNonce) {
      return;
    }
    this.clearRequestTimeout(requestId);

    const candidate: unknown = {
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: this.sessionNonce,
      kind: "bep.result",
      requestId,
      method,
      payload,
    };
    if (
      !isBepEngineToHostMessage(candidate) ||
      !this.resultMatchesRequest(activeRequest, candidate)
    ) {
      this.activeRequests.delete(requestId);
      const invalidMessage = "Engine produced an invalid or uncorrelated result";
      this.postError(requestId, method, {
        code: "internal-error",
        message: invalidMessage,
        retryable: false,
      });
      if (method === "load-bearoff" && this.runtime) {
        // The worker may have mutated process-wide bearoff state while metadata stayed heuristic.
        const staleRuntime = this.runtime;
        this.runtime = null;
        this.runtimePromise = null;
        staleRuntime.dispose();
        for (const [activeId, activeReq] of this.activeRequests) {
          this.clearRequestTimeout(activeId);
          this.postError(activeId, activeReq.method, {
            code: "engine-crash",
            message: "Engine runtime reset after an invalid bearoff load result",
            retryable: true,
          });
        }
        this.activeRequests.clear();
        this.onStatusChange?.("failed", invalidMessage);
      }
      return;
    }

    this.activeRequests.delete(requestId);
    if (
      candidate.kind === "bep.result" &&
      (candidate.method === "hello" || candidate.method === "load-bearoff")
    ) {
      this.metadata = candidate.payload.metadata;
      this.bearoffDowngradePending = null;
      if (candidate.method === "load-bearoff") {
        this.loadedBearoffDatabase = candidate.payload.database;
      }
    }
    this.port?.postMessage(candidate);
  }

  private resultMatchesRequest(
    request: BepRequestMessage,
    result: BepEngineToHostMessage,
  ): boolean {
    if (result.kind !== "bep.result" || result.method !== request.method) {
      return false;
    }
    if (request.method === "hello" && result.method === "hello") {
      return (
        result.payload.metadata.engineId === "gnubg-capsule" &&
        result.payload.metadata.runtime.transport === "iframe"
      );
    }
    if (request.method === "choose-turn" && result.method === "choose-turn") {
      const legalTurnIds = new Set(
        request.payload.legalTurns.map(({ id }) => id),
      );
      if (
        result.payload.positionRevision !== request.payload.position.revision ||
        !legalTurnIds.has(result.payload.chosenTurnId)
      ) {
        return false;
      }
      const rankedTurns = result.payload.rankedTurns;
      if (rankedTurns === undefined) {
        return true;
      }
      const requestedCandidateLimit =
        request.payload.settings.limits.candidateLimit ?? legalTurnIds.size;
      const rankingLimit = Math.min(
        requestedCandidateLimit,
        legalTurnIds.size,
      );
      return (
        rankedTurns.length > 0 &&
        rankedTurns.length <= rankingLimit &&
        rankedTurns.every(({ turnId }) => legalTurnIds.has(turnId)) &&
        rankedTurns.find(({ rank }) => rank === 1)?.turnId ===
          result.payload.chosenTurnId
      );
    }
    if (request.method === "decide-cube" && result.method === "decide-cube") {
      return (
        result.payload.positionRevision === request.payload.position.revision &&
        request.payload.legalDecisions.includes(result.payload.decision)
      );
    }
    if (request.method === "analyze-checker" && result.method === "analyze-checker") {
      const expectedProvenance =
        request.payload.profile === "deep-2ply-v1"
          ? this.metadata?.capabilities.analysis?.deepProvenance
          : this.metadata?.capabilities.analysis?.quickProvenance;
      return bepCheckerAnalysisMatchesRequest(request.payload, result.payload) &&
        result.payload.provenance.engineId === this.metadata?.engineId &&
        result.payload.provenance.engineVersion === this.metadata?.version &&
        result.payload.provenance.buildId === this.metadata?.buildId &&
        (!expectedProvenance ||
          result.payload.provenance.bearoff === expectedProvenance.bearoff);
    }
    if (request.method === "analyze-cube" && result.method === "analyze-cube") {
      const expectedProvenance =
        request.payload.profile === "deep-2ply-v1"
          ? this.metadata?.capabilities.analysis?.deepProvenance
          : this.metadata?.capabilities.analysis?.quickProvenance;
      return bepCubeAnalysisMatchesRequest(request.payload, result.payload) &&
        result.payload.provenance.engineId === this.metadata?.engineId &&
        result.payload.provenance.engineVersion === this.metadata?.version &&
        result.payload.provenance.buildId === this.metadata?.buildId &&
        (!expectedProvenance ||
          result.payload.provenance.bearoff === expectedProvenance.bearoff);
    }
    if (request.method === "load-bearoff" && result.method === "load-bearoff") {
      return bepLoadBearoffMatchesRequest(request.payload, result.payload) &&
        result.payload.metadata.engineId === this.metadata?.engineId &&
        result.payload.metadata.version === this.metadata?.version &&
        result.payload.metadata.buildId === this.metadata?.buildId;
    }
    return false;
  }

  private handleWorkerFatal(runtime: WorkerRuntime, error: Error): void {
    if (this.runtime !== runtime) {
      return;
    }
    this.runtime = null;
    this.runtimePromise = null;
    runtime.dispose();
    for (const [requestId, request] of this.activeRequests) {
      this.clearRequestTimeout(requestId);
      this.postError(requestId, request.method, {
        code: "engine-crash",
        message: error.message,
        retryable: true,
      });
    }
    this.activeRequests.clear();
    this.onStatusChange?.("failed", error.message);
  }

  private armRequestTimeout(
    runtime: WorkerRuntime,
    request: BepRequestMessage,
  ): void {
    if (request.method === "hello") {
      return;
    }
    const timeMs =
      request.method === "load-bearoff"
        ? BEP_RUNTIME_LIMITS.maxTimeMs
        : request.method === "analyze-checker" ||
            request.method === "analyze-cube"
          ? request.payload.timeMs
          : request.payload.settings.limits.timeMs;
    if (timeMs === undefined) {
      return;
    }
    this.clearRequestTimeout(request.requestId);
    const timeoutId = globalThis.setTimeout(() => {
      if (
        this.runtime !== runtime ||
        !this.activeRequests.delete(request.requestId)
      ) {
        return;
      }
      this.clearRequestTimeout(request.requestId);
      const message = `Engine exceeded its ${timeMs} ms request budget`;
      this.postError(request.requestId, request.method, {
        code: "timeout",
        message,
        retryable: true,
      });

      this.runtime = null;
      this.runtimePromise = null;
      runtime.cancel(request.requestId);
      for (const [activeId, activeRequest] of this.activeRequests) {
        this.clearRequestTimeout(activeId);
        this.postError(activeId, activeRequest.method, {
          code: "engine-crash",
          message: "Engine runtime restarted after another request timed out",
          retryable: true,
        });
      }
      this.activeRequests.clear();
      this.onStatusChange?.("failed", message);
    }, timeMs);
    this.requestTimeouts.set(request.requestId, timeoutId);
  }

  private clearRequestTimeout(requestId: string): void {
    const timeoutId = this.requestTimeouts.get(requestId);
    if (timeoutId === undefined) {
      return;
    }
    globalThis.clearTimeout(timeoutId);
    this.requestTimeouts.delete(requestId);
  }

  private clearAllRequestTimeouts(): void {
    for (const timeoutId of this.requestTimeouts.values()) {
      globalThis.clearTimeout(timeoutId);
    }
    this.requestTimeouts.clear();
  }

  private postError(
    requestId: string,
    method: BepMethod,
    error: BepEngineError,
  ): void {
    if (!this.sessionNonce || this.disposed) {
      return;
    }
    const message: unknown = {
      protocol: BEP_PROTOCOL,
      version: BEP_VERSION,
      sessionNonce: this.sessionNonce,
      kind: "bep.error",
      requestId,
      method,
      error,
    };
    if (isBepEngineToHostMessage(message)) {
      this.port?.postMessage(message);
    }
  }
}
