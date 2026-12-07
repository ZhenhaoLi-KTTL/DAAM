import { create } from 'zustand';
import type { RuntimeSourceMode } from '../config/runtimeConfig';
import type {
  HealthResponse,
  ShutdownReason,
  StateSnapshot,
  WindowLabel,
  WindowRole,
} from '../types/protocol';

export type ConnectionPhase =
  | 'initializing'
  | 'ipc_error'
  | 'connecting'
  | 'connected'
  | 'auth_failed'
  | 'stopped'
  | 'disconnected';

export interface RuntimeSummary {
  httpBaseUrl: string;
  wsUrl: string;
  port: number;
  dataDir: string;
  devMode: boolean;
  protocolVersion: string;
  tokenLoaded: boolean;
}

export interface UnauthProbeResult {
  httpStatus: number | null;
  corsReadable: boolean;
  detail: string;
  checkedAt: string;
}

export interface FeedbackBanner {
  code: string;
  message: string;
  requestId?: string;
  ts: string;
}

export interface ShutdownInfo {
  reason: ShutdownReason | null;
  closeCode: number | null;
  ts: string;
}

export interface ProtocolLogEntry {
  id: number;
  at: string;
  direction: 'http' | 'ws-out' | 'ws-in' | 'sys';
  summary: string;
}

interface RuntimeStoreState {
  phase: ConnectionPhase;
  sourceMode: RuntimeSourceMode | null;
  windowLabel: WindowLabel | null;
  windowRole: WindowRole | null;
  runtimeSummary: RuntimeSummary | null;
  health: (HealthResponse & { httpStatus: number; checkedAt: string }) | null;
  unauthProbe: UnauthProbeResult | null;
  connectionId: string | null;
  snapshot: StateSnapshot | null;
  lastPongTs: string | null;
  lastFeedback: FeedbackBanner | null;
  shutdownInfo: ShutdownInfo | null;
  errorDetail: string | null;
  protocolLog: ProtocolLogEntry[];
  resetForConnect: (meta?: {
    sourceMode: RuntimeSourceMode;
    windowLabel: WindowLabel;
    windowRole: WindowRole;
    runtimeSummary: RuntimeSummary;
  }) => void;
  setPhase: (phase: ConnectionPhase, errorDetail?: string | null) => void;
  setHealth: (health: HealthResponse & { httpStatus: number; checkedAt: string }) => void;
  setUnauthProbe: (probe: UnauthProbeResult) => void;
  setConnected: (connectionId: string) => void;
  setSnapshot: (snapshot: StateSnapshot) => void;
  updateSnapshot: (updater: (prev: StateSnapshot | null) => StateSnapshot | null) => void;
  setLastPongTs: (ts: string) => void;
  setFeedback: (feedback: FeedbackBanner | null) => void;
  setShutdownInfo: (info: ShutdownInfo) => void;
  appendLog: (direction: ProtocolLogEntry['direction'], summary: string) => void;
}

let nextLogId = 1;
const MAX_LOGS = 40;

export const useRuntimeStore = create<RuntimeStoreState>((set) => ({
  phase: 'initializing',
  sourceMode: null,
  windowLabel: null,
  windowRole: null,
  runtimeSummary: null,
  health: null,
  unauthProbe: null,
  connectionId: null,
  snapshot: null,
  lastPongTs: null,
  lastFeedback: null,
  shutdownInfo: null,
  errorDetail: null,
  protocolLog: [],

  resetForConnect: (meta) =>
    set((state) => ({
      phase: meta ? 'connecting' : 'initializing',
      sourceMode: meta ? meta.sourceMode : state.sourceMode,
      windowLabel: meta ? meta.windowLabel : state.windowLabel,
      windowRole: meta ? meta.windowRole : state.windowRole,
      runtimeSummary: meta ? meta.runtimeSummary : null,
      health: null,
      connectionId: null,
      lastFeedback: null,
      shutdownInfo: null,
      errorDetail: null,
    })),

  setPhase: (phase, errorDetail = null) =>
    set((state) => ({
      phase,
      errorDetail,
      lastFeedback: phase === 'connected' ? state.lastFeedback : null,
    })),

  setHealth: (health) => set({ health }),

  setUnauthProbe: (unauthProbe) => set({ unauthProbe }),

  setConnected: (connectionId) =>
    set({
      phase: 'connected',
      connectionId,
      errorDetail: null,
    }),

  setSnapshot: (snapshot) => set({ snapshot }),

  updateSnapshot: (updater) =>
    set((state) => ({
      snapshot: updater(state.snapshot),
    })),

  setLastPongTs: (lastPongTs) => set({ lastPongTs }),

  setFeedback: (lastFeedback) => set({ lastFeedback }),

  setShutdownInfo: (shutdownInfo) => set({ shutdownInfo }),

  appendLog: (direction, summary) =>
    set((state) => {
      const entry: ProtocolLogEntry = {
        id: nextLogId++,
        at: new Date().toISOString().slice(11, 23),
        direction,
        summary,
      };
      const next = [...state.protocolLog, entry];
      return {
        protocolLog: next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next,
      };
    }),
}));
