import { create } from 'zustand';
import {
  createInitialChatState,
  finalizeOrphanedStreamingTurns,
  type ChatState,
} from '../chat/chatState';
import type { RuntimeSourceMode } from '../config/runtimeConfig';
import { createInitialOpsState, type OpsState } from '../ops/opsState';
import { createInitialTodayState, type TodayState } from '../today/todayState';
import type {
  AiConfigResponse,
  CharacterPackManifest,
  HealthResponse,
  PackSummary,
  ShutdownReason,
  StateSnapshot,
  TestFallbackResponse,
  WindowLabel,
  WindowRole,
  WorkbenchRoute,
} from '../types/protocol';

export type WorkbenchTab = 'chat' | WorkbenchRoute;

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

export interface NavigationNotice {
  route: WorkbenchRoute;
  highlightId: string | null;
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
  packs: PackSummary[];
  packsLoading: boolean;
  packsError: string | null;
  switchingPackId: string | null;
  activeManifest: CharacterPackManifest | null;
  activeWorkbenchRoute: WorkbenchRoute;
  activeWorkbenchTab: WorkbenchTab;
  lastNavigation: NavigationNotice | null;
  bubbleSyncSeq: number;
  chat: ChatState;
  aiConfig: AiConfigResponse | null;
  aiConfigLoading: boolean;
  aiConfigSaving: boolean;
  aiConfigError: string | null;
  fallbackProbeLoading: boolean;
  fallbackProbeResult: (TestFallbackResponse & { checkedAt: string }) | null;
  today: TodayState;
  ops: OpsState;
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
  setPacksLoading: (loading: boolean) => void;
  setPacksData: (activePackId: string, packs: PackSummary[]) => void;
  setPacksError: (error: string | null) => void;
  setSwitchingPackId: (packId: string | null) => void;
  applySwitchedPack: (activePackId: string, manifest: CharacterPackManifest) => void;
  setWorkbenchRoute: (
    route: WorkbenchRoute,
    meta?: { highlightId?: string | null; ts?: string },
  ) => void;
  setWorkbenchTab: (tab: WorkbenchTab) => void;
  bumpBubbleSyncSeq: () => void;
  updateChat: (updater: (prev: ChatState) => ChatState) => void;
  setAiConfigLoading: (loading: boolean) => void;
  setAiConfigSaving: (saving: boolean) => void;
  setAiConfig: (config: AiConfigResponse | null) => void;
  setAiConfigError: (error: string | null) => void;
  setFallbackProbeLoading: (loading: boolean) => void;
  setFallbackProbeResult: (result: (TestFallbackResponse & { checkedAt: string }) | null) => void;
  updateToday: (updater: (prev: TodayState) => TodayState) => void;
  updateOps: (updater: (prev: OpsState) => OpsState) => void;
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
  packs: [],
  packsLoading: false,
  packsError: null,
  switchingPackId: null,
  activeManifest: null,
  activeWorkbenchRoute: 'today',
  activeWorkbenchTab: 'today',
  lastNavigation: null,
  bubbleSyncSeq: 0,
  chat: createInitialChatState(),
  aiConfig: null,
  aiConfigLoading: false,
  aiConfigSaving: false,
  aiConfigError: null,
  fallbackProbeLoading: false,
  fallbackProbeResult: null,
  today: createInitialTodayState(),
  ops: createInitialOpsState(),

  resetForConnect: (meta) =>
    set((state) => {
      const hasStreamingBound = Object.values(state.chat.boundTurns).some(
        (turn) => turn.status === 'streaming',
      );
      const shouldReconcileChat =
        state.chat.activeTurnId !== null ||
        state.chat.submitting ||
        Object.keys(state.chat.bufferedTurns).length > 0 ||
        state.chat.needsReconcile ||
        hasStreamingBound;
      const nextChat = shouldReconcileChat
        ? {
            ...finalizeOrphanedStreamingTurns(state.chat),
            activeTurnId: null,
            submitting: false,
            bufferedTurns: {},
            needsReconcile: true,
          }
        : state.chat;

      return {
        phase: meta ? 'connecting' : 'initializing',
        sourceMode: meta ? meta.sourceMode : state.sourceMode,
        windowLabel: meta ? meta.windowLabel : state.windowLabel,
        windowRole: meta ? meta.windowRole : state.windowRole,
        runtimeSummary: meta ? meta.runtimeSummary : null,
        health: null,
        unauthProbe: null,
        connectionId: null,
        snapshot: null,
        lastFeedback: null,
        shutdownInfo: null,
        errorDetail: null,
        packsError: null,
        switchingPackId: null,
        aiConfigError: null,
        fallbackProbeLoading: false,
        fallbackProbeResult: null,
        chat: nextChat,
        today: {
          ...state.today,
          loading: false,
          routinesLoading: false,
          error: null,
          notice: null,
          mutatingKeys: {},
        },
        ops: {
          ...state.ops,
          systemStatus: null,
          statusLoading: false,
          statusError: null,
          killSwitchSaving: false,
          killSwitchError: null,
          killSwitchNotice: null,
          backupsLoading: false,
          backupRunning: false,
          backupsError: null,
          backupNotice: null,
          snapshotExporting: false,
          snapshotExportError: null,
          snapshotImporting: false,
          lastImportPreview: null,
          snapshotImportError: null,
          diagnosticsExporting: false,
          diagnosticsError: null,
        },
      };
    }),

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

  setPacksLoading: (packsLoading) => set({ packsLoading }),

  setPacksData: (activePackId, packs) =>
    set((state) => {
      const targetPackId = state.snapshot?.active_pack_id ?? activePackId;
      const matched =
        targetPackId === 'unavailable'
          ? null
          : (packs.find((pack) => pack.id === targetPackId && pack.valid && pack.manifest) ??
            packs.find((pack) => pack.id === activePackId && pack.valid && pack.manifest) ??
            packs.find((pack) => pack.is_active && pack.valid && pack.manifest) ??
            null);
      return {
        packs,
        packsError: null,
        activeManifest: matched?.manifest ?? null,
      };
    }),

  setPacksError: (packsError) => set({ packsError }),

  setSwitchingPackId: (switchingPackId) => set({ switchingPackId }),

  applySwitchedPack: (activePackId, manifest) =>
    set((state) => ({
      activeManifest: manifest,
      packsError: null,
      packs: state.packs.map((pack) => ({
        ...pack,
        is_active: pack.valid && pack.id === activePackId,
        manifest: pack.id === activePackId ? manifest : pack.manifest,
      })),
      snapshot: state.snapshot ? { ...state.snapshot, active_pack_id: activePackId } : null,
    })),

  setWorkbenchRoute: (activeWorkbenchRoute, meta) =>
    set((state) => ({
      activeWorkbenchRoute,
      activeWorkbenchTab: activeWorkbenchRoute,
      lastNavigation: meta?.ts
        ? {
            route: activeWorkbenchRoute,
            highlightId: meta.highlightId ?? null,
            ts: meta.ts,
          }
        : state.lastNavigation,
    })),

  setWorkbenchTab: (tab) =>
    set((state) => ({
      activeWorkbenchTab: tab,
      activeWorkbenchRoute: tab === 'chat' ? state.activeWorkbenchRoute : tab,
    })),

  bumpBubbleSyncSeq: () =>
    set((state) => ({
      bubbleSyncSeq: state.bubbleSyncSeq + 1,
    })),

  updateChat: (updater) =>
    set((state) => ({
      chat: updater(state.chat),
    })),

  setAiConfigLoading: (aiConfigLoading) => set({ aiConfigLoading }),

  setAiConfigSaving: (aiConfigSaving) => set({ aiConfigSaving }),

  setAiConfig: (aiConfig) => set({ aiConfig }),

  setAiConfigError: (aiConfigError) => set({ aiConfigError }),

  setFallbackProbeLoading: (fallbackProbeLoading) => set({ fallbackProbeLoading }),

  setFallbackProbeResult: (fallbackProbeResult) => set({ fallbackProbeResult }),

  updateToday: (updater) =>
    set((state) => ({
      today: updater(state.today),
    })),

  updateOps: (updater) =>
    set((state) => ({
      ops: updater(state.ops),
    })),
}));
