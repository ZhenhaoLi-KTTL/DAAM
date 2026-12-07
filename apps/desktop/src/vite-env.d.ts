/// <reference types="vite/client" />

interface DaamDevConfig {
  enabled: boolean;
  port: number;
  authToken: string;
  dataDir: string;
}

declare const __DAAM_DEV_CONFIG__: DaamDevConfig | null;
