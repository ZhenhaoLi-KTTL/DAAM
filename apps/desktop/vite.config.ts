import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const TOKEN_RE = /^[0-9a-f]{64}$/;

function dirFromImportMeta(relativePath: string): string {
  const pathname = decodeURIComponent(new URL(relativePath, import.meta.url).pathname);
  return pathname.replace(/^\/([A-Za-z]:)/, '$1').replace(/\/+$/, '');
}

function parsePort(raw: string | undefined, fallback: number, name: string): number {
  if (!raw || !raw.trim()) {
    return fallback;
  }
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} must be an integer between 1 and 65535, got: ${raw}`);
  }
  return value;
}

export default defineConfig(({ command, mode }) => {
  const desktopRoot = dirFromImportMeta('.');
  const repoRoot = dirFromImportMeta('../..');
  const samplePackRoot = dirFromImportMeta('../../assets/sample-pack');
  const nodeEnv =
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

  // Read explicitly allowlisted DAAM_* variables for dev server only; never expose via import.meta.env.
  const repoEnv = loadEnv(mode, repoRoot, 'DAAM_');
  const localEnv = loadEnv(mode, desktopRoot, 'DAAM_');
  const pickEnv = (key: string): string | undefined =>
    nodeEnv[key] ?? localEnv[key] ?? repoEnv[key];

  const vitePort = parsePort(pickEnv('DAAM_VITE_PORT'), 5173, 'DAAM_VITE_PORT');

  let devConfigDefine = 'null';
  if (command === 'serve') {
    const devMode = pickEnv('DAAM_DEV_MODE') === '1';
    const backendPort = parsePort(pickEnv('DAAM_DEV_PORT'), 18765, 'DAAM_DEV_PORT');
    const rawToken = pickEnv('DAAM_AUTH_TOKEN')?.trim() ?? '';
    const authToken = devMode && TOKEN_RE.test(rawToken) ? rawToken : '';
    const dataDir = pickEnv('DAAM_DATA_DIR')?.trim() ?? '';
    devConfigDefine = JSON.stringify({
      enabled: devMode,
      port: backendPort,
      authToken,
      dataDir,
    });
  }

  return {
    plugins: [react(), tailwindcss()],
    envPrefix: 'DAAM_PUBLIC_',
    define: {
      __DAAM_DEV_CONFIG__: devConfigDefine,
    },
    server: {
      host: '127.0.0.1',
      port: vitePort,
      strictPort: true,
      cors: {
        origin: [`http://127.0.0.1:${vitePort}`, `http://localhost:${vitePort}`],
      },
      fs: {
        allow: [desktopRoot, samplePackRoot],
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  };
});
