import { CapsuleController, type CapsuleStatus } from "./capsule/controller";
import { getAllowedParentOrigins } from "./capsule/config";
import "./styles.css";

const statusElement = document.querySelector<HTMLElement>("#capsule-status");
const assetBase = import.meta.env.VITE_GNUBG_ASSET_BASE;
if (!assetBase) {
  throw new Error("VITE_GNUBG_ASSET_BASE is required");
}
const engineAssetBaseUrl = new URL(assetBase, window.location.href);
const bearoffBase = import.meta.env.VITE_GNUBG_BEAROFF_BASE?.trim();
const bearoffOsSha256 = import.meta.env.VITE_GNUBG_BEAROFF_OS_SHA256?.trim();
const bearoffTsSha256 = import.meta.env.VITE_GNUBG_BEAROFF_TS_SHA256?.trim();
const bearoffBytes = Number(import.meta.env.VITE_GNUBG_BEAROFF_BYTES);
const bearoffTransferBytes = Number(
  import.meta.env.VITE_GNUBG_BEAROFF_TRANSFER_BYTES,
);
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const bearoffAssets = (() => {
  if (
    !bearoffBase ||
    !bearoffOsSha256 ||
    !bearoffTsSha256 ||
    !SHA256_HEX.test(bearoffOsSha256) ||
    !SHA256_HEX.test(bearoffTsSha256) ||
    !Number.isSafeInteger(bearoffBytes) ||
    bearoffBytes <= 0
  ) {
    return undefined;
  }
  try {
    const baseUrl = new URL(bearoffBase, window.location.href);
    return {
      oneSidedUrl: new URL("gnubg_os0.bd", baseUrl).href,
      twoSidedUrl: new URL("gnubg_ts0.bd", baseUrl).href,
      oneSidedSha256: bearoffOsSha256,
      twoSidedSha256: bearoffTsSha256,
      approximateDownloadBytes: bearoffBytes,
      ...(Number.isSafeInteger(bearoffTransferBytes) &&
      bearoffTransferBytes > 0
        ? { approximateTransferBytes: bearoffTransferBytes }
        : {}),
    };
  } catch {
    return undefined;
  }
})();

const labels: Record<CapsuleStatus, string> = {
  waiting: "Waiting for a private channel",
  connected: "Private channel connected",
  initializing: "Initializing GNU Backgammon",
  ready: "GNU Backgammon ready",
  failed: "Engine initialization failed",
  disposed: "Session disposed",
};

const controller = new CapsuleController({
  allowedParentOrigins: getAllowedParentOrigins(),
  workerAssetUrl: new URL(
    "./gnubg-engine.worker.js",
    window.location.href,
  ).href,
  engineAssets: {
    moduleUrl: new URL("gnubg-wasm.mjs", engineAssetBaseUrl).href,
    wasmUrl: new URL("gnubg-wasm.wasm", engineAssetBaseUrl).href,
    dataUrl: new URL("gnubg-wasm.data", engineAssetBaseUrl).href,
    ...(bearoffAssets ? { bearoff: bearoffAssets } : {}),
  },
  onStatusChange: (status, detail) => {
    if (statusElement) {
      statusElement.textContent = detail
        ? `${labels[status]}: ${detail}`
        : labels[status];
    }
    document.documentElement.dataset.capsuleStatus = status;
  },
});

// This runs before the iframe load event, so the one-time bootstrap message
// cannot race ahead of the listener.
controller.start();
