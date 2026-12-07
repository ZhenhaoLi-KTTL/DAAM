import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  labelToRole,
  roleToLabel,
  type RuntimeConfig,
  type WindowLabel,
  type WindowRole,
} from '../types/protocol';

const HTTP_LOOPBACK_RE = /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/;
const WS_LOOPBACK_RE = /^ws:\/\/127\.0\.0\.1:[0-9]{1,5}\/ws$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;

export type RuntimeSourceMode = 'tauri' | 'chrome-dev';

export interface ResolvedWindowRuntime {
  sourceMode: RuntimeSourceMode;
  windowLabel: WindowLabel;
  windowRole: WindowRole;
  config: RuntimeConfig;
}

function parseDevRoleFromSearch(): WindowRole {
  const raw = new URLSearchParams(window.location.search).get('window')?.trim().toLowerCase();
  if (raw === 'pet' || raw === 'bubble' || raw === 'workbench') {
    return raw;
  }
  return 'workbench';
}

export function detectInitialWindowRole(): WindowRole | null {
  if (isTauri()) {
    try {
      return labelToRole(getCurrentWindow().label);
    } catch {
      return null;
    }
  }
  if (__DAAM_DEV_CONFIG__?.enabled) {
    return parseDevRoleFromSearch();
  }
  return null;
}

function assertValidRuntimeConfig(config: RuntimeConfig, context: string): RuntimeConfig {
  if (!config || typeof config !== 'object') {
    throw new Error(`${context}：返回配置对象无效`);
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error(`${context}：后端端口无效 (${String(config.port)})`);
  }
  if (typeof config.http_base_url !== 'string' || !HTTP_LOOPBACK_RE.test(config.http_base_url)) {
    throw new Error(
      `${context}：http_base_url 必须锁定 127.0.0.1，实际为 ${String(config.http_base_url)}`,
    );
  }
  const expectedHttpBaseUrl = `http://127.0.0.1:${config.port}`;
  if (config.http_base_url !== expectedHttpBaseUrl) {
    throw new Error(
      `${context}：http_base_url 端口与 port (${config.port}) 不一致，实际为 ${config.http_base_url}`,
    );
  }
  if (typeof config.ws_url !== 'string' || !WS_LOOPBACK_RE.test(config.ws_url)) {
    throw new Error(
      `${context}：ws_url 必须为无查询参数的 ws://127.0.0.1:<port>/ws，实际为 ${String(config.ws_url)}`,
    );
  }
  const expectedWsUrl = `ws://127.0.0.1:${config.port}/ws`;
  if (config.ws_url !== expectedWsUrl) {
    throw new Error(
      `${context}：ws_url 端口与 port (${config.port}) 不一致，实际为 ${config.ws_url}`,
    );
  }
  if (typeof config.auth_token !== 'string' || !TOKEN_RE.test(config.auth_token)) {
    throw new Error(`${context}：缺少有效的 64 位小写十六进制会话令牌`);
  }
  if (typeof config.dev_mode !== 'boolean') {
    throw new Error(`${context}：dev_mode 必须为布尔值`);
  }
  if (typeof config.data_dir !== 'string' || config.data_dir.trim().length === 0) {
    throw new Error(`${context}：data_dir 必须为非空字符串`);
  }
  if (config.protocol_version !== 'm0-v1') {
    throw new Error(`${context}：协议版本不匹配 (${String(config.protocol_version)})`);
  }
  return config;
}

export class RuntimeResolutionError extends Error {
  readonly sourceMode?: RuntimeSourceMode;
  readonly windowLabel?: WindowLabel;
  readonly windowRole?: WindowRole;

  constructor(
    message: string,
    meta?: { sourceMode: RuntimeSourceMode; windowLabel: WindowLabel; windowRole: WindowRole },
  ) {
    super(message);
    this.name = 'RuntimeResolutionError';
    this.sourceMode = meta?.sourceMode;
    this.windowLabel = meta?.windowLabel;
    this.windowRole = meta?.windowRole;
  }
}

export async function resolveWindowRuntime(): Promise<ResolvedWindowRuntime> {
  if (isTauri()) {
    let rawLabel = '';
    try {
      rawLabel = getCurrentWindow().label;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new RuntimeResolutionError(`Tauri 窗口标签读取失败：${detail}`);
    }

    const windowRole = labelToRole(rawLabel);
    if (!windowRole) {
      throw new RuntimeResolutionError(`Tauri 窗口标签不受支持：${rawLabel || '(empty)'}`);
    }

    const meta = {
      sourceMode: 'tauri' as const,
      windowLabel: rawLabel as WindowLabel,
      windowRole,
    };

    let config: RuntimeConfig;
    try {
      config = await invoke<RuntimeConfig>('get_runtime_config');
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new RuntimeResolutionError(
        `Tauri IPC get_runtime_config 调用失败 (${rawLabel})：${detail}`,
        meta,
      );
    }

    try {
      return {
        ...meta,
        config: assertValidRuntimeConfig(config, `Tauri IPC (${rawLabel})`),
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new RuntimeResolutionError(detail, meta);
    }
  }

  const windowRole = parseDevRoleFromSearch();
  const windowLabel = roleToLabel(windowRole);
  const meta = { sourceMode: 'chrome-dev' as const, windowLabel, windowRole };
  const devConfig = __DAAM_DEV_CONFIG__;

  if (!devConfig || !devConfig.enabled) {
    throw new RuntimeResolutionError(
      '当前页面未运行在 Tauri 壳内，且开发模式直连未启用（生产构建不包含开发令牌）。请通过 Tauri 启动或以 DAAM_DEV_MODE=1 启动 Vite 开发服务。',
    );
  }

  if (!Number.isInteger(devConfig.port) || devConfig.port < 1 || devConfig.port > 65535) {
    throw new RuntimeResolutionError(`Chrome 开发配置端口无效：${String(devConfig.port)}`, meta);
  }

  if (!TOKEN_RE.test(devConfig.authToken)) {
    throw new RuntimeResolutionError(
      'Chrome 开发模式未检测到有效的 64 位小写十六进制 DAAM_AUTH_TOKEN（请将其写入隔离的本地开发配置并保持同源 Vite 启动）。',
      meta,
    );
  }

  let config: RuntimeConfig;
  try {
    config = assertValidRuntimeConfig(
      {
        http_base_url: `http://127.0.0.1:${devConfig.port}`,
        ws_url: `ws://127.0.0.1:${devConfig.port}/ws`,
        port: devConfig.port,
        auth_token: devConfig.authToken,
        data_dir: devConfig.dataDir || '(dev-isolated)',
        dev_mode: true,
        protocol_version: 'm0-v1',
      },
      'Chrome 开发配置',
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new RuntimeResolutionError(detail, meta);
  }

  return {
    ...meta,
    config,
  };
}
