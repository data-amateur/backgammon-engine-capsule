/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ALLOWED_PARENT_ORIGINS?: string;
  readonly VITE_CAPSULE_PUBLIC_ORIGIN?: string;
  readonly VITE_BUILD_ID?: string;
  readonly VITE_SOURCE_URL?: string;
  readonly VITE_LICENSE_URL?: string;
  readonly VITE_GNUBG_ASSET_BASE?: string;
  readonly VITE_GNUBG_BEAROFF_BASE?: string;
  readonly VITE_GNUBG_BEAROFF_OS_SHA256?: string;
  readonly VITE_GNUBG_BEAROFF_TS_SHA256?: string;
  readonly VITE_GNUBG_BEAROFF_BYTES?: string;
  readonly VITE_GNUBG_BEAROFF_TRANSFER_BYTES?: string;
  readonly VITE_MOCK_RESPONSE_DELAY_MS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
