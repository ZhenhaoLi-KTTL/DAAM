import {
  applyHistoryPage,
  bindAcceptedTurn,
  bufferOrApplyChatDelta,
  bufferOrApplyChatDone,
  finalizeOrphanedStreamingTurns,
  markTurnCancelling,
  setPackBucketError,
  setPackBucketLoading,
} from '../chat/chatState';
import {
  resolveWindowRuntime,
  RuntimeResolutionError,
  type ResolvedWindowRuntime,
} from '../config/runtimeConfig';
import { useRuntimeStore } from '../store/runtimeStore';
import { BACKUP_KIND_LABELS, describeOpsHttpError, KILL_SWITCH_LABELS } from '../ops/opsState';
import {
  clearPendingCheckIn,
  describeTodayHttpError,
  HABIT_ENTRY_TYPE_LABELS,
  markPendingCheckInError,
  pendingCheckInSlotKey,
  prepareMultiCheckInAttempt,
  shouldRefreshTodayOnEvent,
} from '../today/todayState';
import type {
  AiConfigResponse,
  AiConfigUpdateRequest,
  BackupKind,
  BackupListResponse,
  BackupRecord,
  ChatMessagesResponse,
  ChatTurnAccepted,
  ChatTurnCancelResponse,
  ChatTurnModeOverride,
  ClientMessage,
  DiagnosticsExportResponse,
  HabitCheckInRequest,
  HabitCheckInResponse,
  HabitEntryType,
  HealthResponse,
  KillSwitchMode,
  KillSwitchUpdateRequest,
  KillSwitchUpdateResponse,
  PackListResponse,
  PetInteractAction,
  ProviderKind,
  Routine,
  RoutineCreateRequest,
  RoutineListResponse,
  RoutineUpdateRequest,
  RuntimeRestartReason,
  ServerMessage,
  SetActivePackResponse,
  SnapshotExportRequest,
  SnapshotExportResponse,
  SnapshotImportRequest,
  SnapshotImportResponse,
  SnapshotKeyMode,
  SoftDeleteResponse,
  SystemStatusResponse,
  Task,
  TaskCreateRequest,
  TaskUpdateRequest,
  TestFallbackResponse,
  TimeBlock,
  TimeBlockCreateRequest,
  TimeBlockUpdateRequest,
  TodayOverviewResponse,
} from '../types/protocol';

const TOKEN_HEADER = 'X-DAAM-Token';

function isProviderKind(value: unknown): value is ProviderKind {
  return (
    value === 'antigravity' ||
    value === 'openai_compat' ||
    value === 'l0_template' ||
    value === 'mock' ||
    value === 'replay'
  );
}

function isKillSwitchMode(value: unknown): value is KillSwitchMode {
  return value === 'normal' || value === 'dnd' || value === 'kill';
}

async function extractErrorDetail(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: string };
    if (body && typeof body.detail === 'string' && body.detail.trim()) {
      return `HTTP ${response.status}: ${body.detail}`;
    }
  } catch {
    // Keep caller fallback when body is not JSON.
  }
  return fallback;
}

async function readJsonDetail(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { code?: unknown; detail?: unknown };
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    if (code) {
      return code;
    }
    const detail = typeof body?.detail === 'string' ? body.detail.trim() : '';
    if (detail) {
      return detail;
    }
  } catch {
    // Ignore non-JSON error responses.
  }
  return '';
}

function parseAiConfigResponse(parsed: unknown): AiConfigResponse {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI 配置响应不是有效 JSON 对象');
  }
  const c = parsed as Partial<AiConfigResponse>;
  if (
    c.primary_provider !== 'antigravity' ||
    (c.llm_mode !== 'mock' && c.llm_mode !== 'replay' && c.llm_mode !== 'live') ||
    typeof c.fallback_enabled !== 'boolean' ||
    typeof c.openai_compat_base_url !== 'string' ||
    typeof c.openai_compat_model !== 'string' ||
    typeof c.openai_compat_api_key_configured !== 'boolean' ||
    typeof c.agy_timeout_seconds !== 'number' ||
    !c.daily_cap ||
    typeof c.daily_cap !== 'object' ||
    !c.today_usage ||
    typeof c.today_usage !== 'object'
  ) {
    throw new Error('AI 配置响应缺少必要字段');
  }
  return c as AiConfigResponse;
}

export class RuntimeSession {
  private socket: WebSocket | null = null;
  private resolved: ResolvedWindowRuntime | null = null;
  private generation = 0;
  private packsSeq = 0;
  private todaySeq = 0;
  private routinesSeq = 0;
  private systemStatusSeq = 0;
  private backupsSeq = 0;
  private aiConfigSeq = 0;
  private todayRefreshTimer: number | null = null;
  private pendingRoutineRefresh = false;
  private chatSelectionSeq = 0;
  private chatReplaceSeqByPack: Record<string, number> = {};
  private chatPrependSeqByPack: Record<string, number> = {};
  private inFlightReplaceFetchByPack: Record<
    string,
    { gen: number; seq: number; promise: Promise<boolean> }
  > = {};
  private lastSucceededChatReplaceSeqByPack: Record<string, { gen: number; seq: number }> = {};
  private activeReconcile: {
    gen: number;
    packId: string | null;
    submitEpoch: number;
    promise: Promise<boolean>;
  } | null = null;
  private selectedChatPackId: string | null = null;
  private loadedChatPackGen: Record<string, number> = {};
  private boundTurnGenById: Record<string, number> = {};
  private chatSubmitEpoch = 0;
  private submittingTurn = false;
  private fallbackProbeInFlight = false;
  private pendingReconnectReconcile = false;
  private requestSeq = 1;
  private shutdownSeen = false;
  private shutdownTimer: number | null = null;

  private getCurrentActivePackId(): string | null {
    const store = useRuntimeStore.getState();
    const candidate = store.snapshot?.active_pack_id ?? store.activeManifest?.id ?? null;
    if (candidate && candidate !== 'unavailable') {
      return candidate;
    }
    return null;
  }

  async start(options?: { restartReason?: RuntimeRestartReason }): Promise<void> {
    const gen = ++this.generation;
    this.packsSeq += 1;
    this.todaySeq += 1;
    this.routinesSeq += 1;
    this.systemStatusSeq += 1;
    this.backupsSeq += 1;
    this.aiConfigSeq += 1;
    this.chatReplaceSeqByPack = {};
    this.chatPrependSeqByPack = {};
    this.inFlightReplaceFetchByPack = {};
    this.lastSucceededChatReplaceSeqByPack = {};
    this.activeReconcile = null;
    this.loadedChatPackGen = {};
    this.boundTurnGenById = {};
    this.submittingTurn = false;
    this.fallbackProbeInFlight = false;
    this.pendingReconnectReconcile = false;
    this.resolved = null;
    this.teardownSocket();
    this.shutdownSeen = false;

    const store = useRuntimeStore.getState();
    const hadLoadedChat = Object.keys(store.chat.byPack).length > 0;
    const hadPendingChat =
      store.chat.activeTurnId !== null ||
      store.chat.submitting ||
      Object.keys(store.chat.bufferedTurns).length > 0 ||
      store.chat.needsReconcile;
    if (options?.restartReason && (hadLoadedChat || hadPendingChat)) {
      this.pendingReconnectReconcile = true;
    }

    store.resetForConnect();
    store.updateOps((prev) => ({
      ...prev,
      lastRestartNotice: options?.restartReason
        ? { reason: options.restartReason, ts: new Date().toISOString() }
        : null,
    }));
    store.appendLog(
      'sys',
      options?.restartReason
        ? `收到托盘重启通知 (reason=${options.restartReason})，正在刷新运行期配置并重连`
        : '正在解析窗口角色与运行期配置',
    );

    let runtime: ResolvedWindowRuntime;
    try {
      runtime = await resolveWindowRuntime();
    } catch (error) {
      if (gen !== this.generation) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (
        error instanceof RuntimeResolutionError &&
        error.sourceMode &&
        error.windowLabel &&
        error.windowRole
      ) {
        useRuntimeStore.setState({
          sourceMode: error.sourceMode,
          windowLabel: error.windowLabel,
          windowRole: error.windowRole,
        });
      }
      useRuntimeStore.getState().setPhase('ipc_error', message);
      useRuntimeStore.getState().appendLog('sys', `配置解析失败: ${message}`);
      return;
    }

    if (gen !== this.generation) {
      return;
    }

    this.resolved = runtime;
    const { config, sourceMode, windowLabel, windowRole } = runtime;
    useRuntimeStore.getState().resetForConnect({
      sourceMode,
      windowLabel,
      windowRole,
      runtimeSummary: {
        httpBaseUrl: config.http_base_url,
        wsUrl: config.ws_url,
        port: config.port,
        dataDir: config.data_dir,
        devMode: config.dev_mode,
        protocolVersion: config.protocol_version,
        tokenLoaded: true,
      },
    });
    useRuntimeStore
      .getState()
      .appendLog(
        'sys',
        `来源=${sourceMode} 标签=${windowLabel} 角色=${windowRole} 目标=${config.http_base_url}`,
      );

    const healthy = await this.fetchHealth(gen, runtime);
    if (!healthy || gen !== this.generation) {
      return;
    }

    this.openWebSocket(gen, runtime);
  }

  retry(): void {
    void this.start();
  }

  async handleRuntimeRestarted(reason: RuntimeRestartReason): Promise<void> {
    await this.start({ restartReason: reason });
  }

  dispose(): void {
    this.generation += 1;
    this.packsSeq += 1;
    this.todaySeq += 1;
    this.routinesSeq += 1;
    this.systemStatusSeq += 1;
    this.backupsSeq += 1;
    this.aiConfigSeq += 1;
    this.chatReplaceSeqByPack = {};
    this.chatPrependSeqByPack = {};
    this.inFlightReplaceFetchByPack = {};
    this.lastSucceededChatReplaceSeqByPack = {};
    this.activeReconcile = null;
    this.boundTurnGenById = {};
    this.submittingTurn = false;
    this.fallbackProbeInFlight = false;
    this.pendingReconnectReconcile = false;
    this.teardownSocket();
    this.resolved = null;
  }

  async refreshHealth(): Promise<void> {
    if (!this.resolved) {
      return;
    }
    await this.fetchHealth(this.generation, this.resolved);
  }

  async probeUnauthenticatedHealth(): Promise<void> {
    const store = useRuntimeStore.getState();
    const runtime = this.resolved;
    if (!runtime) {
      store.setUnauthProbe({
        httpStatus: null,
        corsReadable: false,
        detail: '尚未解析后端地址，无法发起无令牌诊断。',
        checkedAt: new Date().toISOString(),
      });
      return;
    }

    const gen = this.generation;
    const url = `${runtime.config.http_base_url}/health`;
    store.appendLog('http', `GET ${url} (无 ${TOKEN_HEADER} 诊断)`);

    try {
      const response = await fetch(url, { method: 'GET' });
      if (gen !== this.generation) {
        return;
      }
      let detail = `HTTP ${response.status}`;
      let corsReadable = false;
      try {
        const body = (await response.json()) as { detail?: string };
        if (gen !== this.generation) {
          return;
        }
        corsReadable = true;
        if (body && typeof body.detail === 'string') {
          detail = body.detail;
        }
      } catch {
        corsReadable = false;
      }
      if (gen !== this.generation) {
        return;
      }

      const checkedAt = new Date().toISOString();
      useRuntimeStore.getState().setUnauthProbe({
        httpStatus: response.status,
        corsReadable,
        detail,
        checkedAt,
      });
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- HTTP ${response.status} (CORS 可读=${corsReadable ? '是' : '否'}, detail=${detail})`,
        );
    } catch (error) {
      if (gen !== this.generation) {
        return;
      }
      const detail = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().setUnauthProbe({
        httpStatus: null,
        corsReadable: false,
        detail: `网络或 CORS 拦截: ${detail}`,
        checkedAt: new Date().toISOString(),
      });
      useRuntimeStore.getState().appendLog('http', `<- 无令牌探测异常: ${detail}`);
    }
  }

  sendPing(): void {
    this.sendFrame({ type: 'ping', ts: new Date().toISOString() }, '-> ping');
  }

  sendStateSyncRequest(): void {
    const requestId = `sync-${this.requestSeq++}`;
    this.sendFrame(
      { type: 'state.sync_request', request_id: requestId },
      `-> state.sync_request (${requestId})`,
    );
  }

  sendPetInteract(action: PetInteractAction = 'poke'): void {
    const requestId = `pet-${this.requestSeq++}`;
    this.sendFrame(
      { type: 'pet.interact', action, request_id: requestId },
      `-> pet.interact (${action}, ${requestId})`,
    );
  }

  sendBubbleAction(bubbleId: string, actionId: string): void {
    const requestId = `bubble-${this.requestSeq++}`;
    this.sendFrame(
      {
        type: 'bubble.action',
        bubble_id: bubbleId,
        action_id: actionId,
        request_id: requestId,
      },
      `-> bubble.action (${bubbleId}/${actionId}, ${requestId})`,
    );
  }

  async fetchPacks(): Promise<void> {
    const runtime = this.resolved;
    if (!runtime) {
      return;
    }
    const gen = this.generation;
    const seq = ++this.packsSeq;
    const store = useRuntimeStore.getState();
    store.setPacksLoading(true);

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/packs`, {
        method: 'GET',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
        },
      });
      if (gen !== this.generation || seq !== this.packsSeq) {
        return;
      }
      if (!response.ok) {
        let detail = `HTTP ${response.status} 获取角色包清单失败`;
        try {
          const body = (await response.json()) as { detail?: string };
          if (body && typeof body.detail === 'string') {
            detail = `HTTP ${response.status}: ${body.detail}`;
          }
        } catch {
          // Keep status message when error body is not JSON.
        }
        throw new Error(detail);
      }

      const parsed: unknown = await response.json();
      if (gen !== this.generation || seq !== this.packsSeq) {
        return;
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('角色包清单响应不是有效 JSON 对象');
      }
      const candidate = parsed as Partial<PackListResponse>;
      if (typeof candidate.active_pack_id !== 'string' || !Array.isArray(candidate.packs)) {
        throw new Error('角色包清单字段缺失');
      }

      useRuntimeStore.getState().setPacksData(candidate.active_pack_id, candidate.packs);
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- GET /api/v1/packs (active=${candidate.active_pack_id}, count=${candidate.packs.length})`,
        );
    } catch (error) {
      if (gen !== this.generation || seq !== this.packsSeq) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().setPacksError(message);
      useRuntimeStore.getState().appendLog('http', `<- GET /api/v1/packs 失败: ${message}`);
    } finally {
      if (gen === this.generation && seq === this.packsSeq) {
        useRuntimeStore.getState().setPacksLoading(false);
      }
    }
  }

  async switchActivePack(packId: string): Promise<boolean> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    if (!runtime) {
      store.setPacksError('运行期配置尚未就绪，无法切换角色包。');
      return false;
    }

    const gen = this.generation;
    store.setSwitchingPackId(packId);
    store.setPacksError(null);

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/packs/active`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pack_id: packId }),
      });
      if (gen !== this.generation) {
        return false;
      }
      if (!response.ok) {
        let detail = `HTTP ${response.status} 切换角色包失败`;
        try {
          const body = (await response.json()) as { detail?: string };
          if (body && typeof body.detail === 'string') {
            detail = `HTTP ${response.status}: ${body.detail}`;
          }
        } catch {
          // Keep status message when error body is not JSON.
        }
        throw new Error(detail);
      }

      const parsed: unknown = await response.json();
      if (gen !== this.generation) {
        return false;
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('切换角色包响应不是有效 JSON 对象');
      }
      const candidate = parsed as Partial<SetActivePackResponse>;
      if (
        typeof candidate.active_pack_id !== 'string' ||
        !candidate.manifest ||
        typeof candidate.manifest !== 'object'
      ) {
        throw new Error('切换角色包响应缺少 manifest');
      }

      this.packsSeq += 1;
      useRuntimeStore.getState().applySwitchedPack(candidate.active_pack_id, candidate.manifest);
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- POST /api/v1/packs/active -> ${candidate.active_pack_id} (prev=${candidate.previous_pack_id ?? '-'})`,
        );
      return true;
    } catch (error) {
      if (gen !== this.generation) {
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().setPacksError(message);
      useRuntimeStore.getState().setFeedback({
        code: 'pack_switch_failed',
        message,
        ts: new Date().toISOString(),
      });
      useRuntimeStore.getState().appendLog('http', `<- POST /api/v1/packs/active 失败: ${message}`);
      return false;
    } finally {
      if (gen === this.generation) {
        useRuntimeStore.getState().setSwitchingPackId(null);
      }
    }
  }

  async fetchPackAssetBlob(packId: string, assetPath: string, signal?: AbortSignal): Promise<Blob> {
    const runtime = this.resolved;
    if (!runtime) {
      throw new Error('运行期配置尚未就绪，无法读取角色资源');
    }
    const encodedPath = assetPath
      .split('/')
      .filter((segment) => segment.length > 0)
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    const url = `${runtime.config.http_base_url}/api/v1/packs/${encodeURIComponent(packId)}/assets/${encodedPath}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        [TOKEN_HEADER]: runtime.config.auth_token,
      },
      signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} 无法读取角色素材 ${assetPath}`);
    }
    return await response.blob();
  }

  selectChatPack(packId: string | null): void {
    this.chatSelectionSeq += 1;
    this.selectedChatPackId = packId;
    if (packId && packId !== 'unavailable' && this.resolved) {
      if (this.pendingReconnectReconcile) {
        return;
      }
      if (
        this.activeReconcile &&
        this.activeReconcile.gen === this.generation &&
        (this.activeReconcile.packId === packId || this.activeReconcile.packId === null)
      ) {
        return;
      }
      const inFlightReplace = this.inFlightReplaceFetchByPack[packId];
      if (inFlightReplace && inFlightReplace.gen === this.generation) {
        return;
      }
      const store = useRuntimeStore.getState();
      const bucket = store.chat.byPack[packId];
      const alreadyLoaded =
        Boolean(bucket?.loaded) &&
        this.loadedChatPackGen[packId] === this.generation &&
        !store.chat.needsReconcile;
      if (store.phase === 'connected' && !alreadyLoaded) {
        void this.fetchChatMessages(packId, { mode: 'replace' });
      }
    }
  }

  async fetchChatMessages(
    packId: string,
    options?: {
      beforeHlc?: string;
      limit?: number;
      mode?: 'replace' | 'prepend';
      forceSelectionCheck?: boolean;
    },
  ): Promise<boolean> {
    const runtime = this.resolved;
    if (!runtime || !packId || packId === 'unavailable') {
      return false;
    }

    const gen = this.generation;
    const selectionSeq = this.chatSelectionSeq;
    const mode = options?.mode ?? 'replace';
    const seqMap = mode === 'prepend' ? this.chatPrependSeqByPack : this.chatReplaceSeqByPack;
    const packSeq = (seqMap[packId] ?? 0) + 1;
    seqMap[packId] = packSeq;

    const promise = this.runFetchChatMessages(
      runtime,
      packId,
      gen,
      selectionSeq,
      packSeq,
      mode,
      options?.limit ?? 40,
      options?.beforeHlc,
      options?.forceSelectionCheck,
    );

    if (mode === 'replace') {
      const entry = { gen, seq: packSeq, promise };
      this.inFlightReplaceFetchByPack[packId] = entry;
      void promise.finally(() => {
        if (this.inFlightReplaceFetchByPack[packId] === entry) {
          delete this.inFlightReplaceFetchByPack[packId];
        }
      });
    }

    return promise;
  }

  private async runFetchChatMessages(
    runtime: ResolvedWindowRuntime,
    packId: string,
    gen: number,
    selectionSeq: number,
    packSeq: number,
    mode: 'replace' | 'prepend',
    limit: number,
    beforeHlc?: string,
    forceSelectionCheck?: boolean,
  ): Promise<boolean> {
    const isCurrentFetch = (): boolean => {
      if (gen !== this.generation) {
        return false;
      }
      const latestSeq =
        mode === 'prepend' ? this.chatPrependSeqByPack[packId] : this.chatReplaceSeqByPack[packId];
      return latestSeq === packSeq;
    };
    const loadingKind = mode === 'prepend' ? 'older' : 'initial';
    useRuntimeStore
      .getState()
      .updateChat((prev) => setPackBucketLoading(prev, packId, loadingKind, true));

    const queryParts = [`pack_id=${encodeURIComponent(packId)}`, `limit=${limit}`];
    if (beforeHlc) {
      queryParts.push(`before_hlc=${encodeURIComponent(beforeHlc)}`);
    }
    const url = `${runtime.config.http_base_url}/api/v1/chat/messages?${queryParts.join('&')}`;

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
        },
      });
      if (!isCurrentFetch()) {
        return false;
      }
      if (!response.ok) {
        throw new Error(
          await extractErrorDetail(response, `HTTP ${response.status} 获取聊天记录失败`),
        );
      }

      const parsed: unknown = await response.json();
      if (!isCurrentFetch()) {
        return false;
      }
      const currentActivePack = this.getCurrentActivePackId();
      if (
        forceSelectionCheck !== false &&
        ((currentActivePack !== null && currentActivePack !== packId) ||
          (selectionSeq !== this.chatSelectionSeq &&
            this.selectedChatPackId !== null &&
            this.selectedChatPackId !== packId))
      ) {
        useRuntimeStore
          .getState()
          .updateChat((prev) => setPackBucketLoading(prev, packId, loadingKind, false));
        return false;
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('聊天记录响应不是有效 JSON 对象');
      }
      const candidate = parsed as Partial<ChatMessagesResponse>;
      if (
        typeof candidate.character_id !== 'string' ||
        typeof candidate.has_more !== 'boolean' ||
        !Array.isArray(candidate.messages)
      ) {
        throw new Error('聊天记录响应缺少必要字段');
      }

      const resolvedPackId = candidate.character_id || packId;
      if (mode === 'prepend' && beforeHlc) {
        const chatState = useRuntimeStore.getState().chat;
        const currentBucket = chatState.byPack[resolvedPackId] ?? chatState.byPack[packId];
        const currentOldestHlc = currentBucket?.messages[0]?.updated_hlc ?? null;
        if (currentOldestHlc !== beforeHlc) {
          useRuntimeStore
            .getState()
            .updateChat((prev) => setPackBucketLoading(prev, packId, loadingKind, false));
          useRuntimeStore
            .getState()
            .appendLog(
              'http',
              `<- GET /api/v1/chat/messages 忽略过期分页游标 (pack=${resolvedPackId})`,
            );
          return false;
        }
      }
      useRuntimeStore
        .getState()
        .updateChat((prev) =>
          applyHistoryPage(prev, packId, candidate as ChatMessagesResponse, mode),
        );
      if (mode === 'replace') {
        this.loadedChatPackGen[resolvedPackId] = gen;
        this.lastSucceededChatReplaceSeqByPack[resolvedPackId] = { gen, seq: packSeq };
      }
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- GET /api/v1/chat/messages (pack=${candidate.character_id}, count=${candidate.messages.length}, has_more=${candidate.has_more})`,
        );
      return true;
    } catch (error) {
      if (!isCurrentFetch()) {
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateChat((prev) => setPackBucketError(prev, packId, message));
      useRuntimeStore.getState().appendLog('http', `<- GET /api/v1/chat/messages 失败: ${message}`);
      return false;
    }
  }

  async submitChatTurn(
    message: string,
    modeOverride: ChatTurnModeOverride = 'auto',
  ): Promise<{ ok: boolean; ambiguous?: boolean; error?: string }> {
    const store = useRuntimeStore.getState();
    if (this.submittingTurn || store.chat.submitting || store.chat.activeTurnId) {
      return { ok: false, error: '当前已有对话正在处理中，请稍候或先停止生成。' };
    }
    if (store.chat.needsReconcile) {
      return { ok: false, error: '连接状态尚未同步，请先点击“同步持久化历史”后再发送。' };
    }
    const runtime = this.resolved;
    if (!runtime || store.phase !== 'connected') {
      const error = 'WebSocket 尚未完成鉴权连接，暂时无法发送消息。';
      store.updateChat((prev) => ({ ...prev, submitError: error }));
      return { ok: false, error };
    }
    const activePackId = store.snapshot?.active_pack_id;
    if (!activePackId || activePackId === 'unavailable' || !store.activeManifest) {
      const error = '当前没有可用的有效角色包，请先在角色包页面激活有效角色。';
      store.updateChat((prev) => ({ ...prev, submitError: error }));
      return { ok: false, error };
    }
    if (message.trim().length === 0 || message.length > 4000) {
      const error = '消息内容需为 1–4000 个字符且不能仅包含空白。';
      store.updateChat((prev) => ({ ...prev, submitError: error }));
      return { ok: false, error };
    }

    const gen = this.generation;
    const requestId = `turn-${this.requestSeq++}`;
    this.submittingTurn = true;
    this.chatSubmitEpoch += 1;
    store.updateChat((prev) => ({
      ...prev,
      submitting: true,
      submitError: null,
      cancelNotice: null,
    }));
    store.appendLog('http', `-> POST /api/v1/chat/turns (len=${message.length}, req=${requestId})`);

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/chat/turns`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message,
          request_id: requestId,
          mode_override: modeOverride,
        }),
      });
      if (gen !== this.generation) {
        return { ok: false, error: '连接已切换，请同步历史后确认发送结果。' };
      }

      if (response.status === 409) {
        const rawDetail = await extractErrorDetail(response, '会话忙或当前无有效角色包');
        if (gen !== this.generation) {
          return { ok: false, error: '连接已切换，请同步历史后确认发送结果。' };
        }
        const noPack = rawDetail.includes('No valid character pack');
        const friendly = noPack
          ? '当前没有激活的有效角色包，请先选择可用角色包后再试。'
          : '桌面会话当前已有正在生成的回复，请等待完成、停止生成或先同步持久化历史。';
        useRuntimeStore.getState().updateChat((prev) => ({
          ...prev,
          submitting: false,
          needsReconcile: !noPack && prev.activeTurnId === null ? true : prev.needsReconcile,
          submitError: friendly,
        }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- HTTP 409 /api/v1/chat/turns (${rawDetail})`);
        return { ok: false, error: friendly };
      }

      if (
        response.status === 400 ||
        response.status === 401 ||
        response.status === 403 ||
        response.status === 422
      ) {
        const detail = await extractErrorDetail(response, `HTTP ${response.status} 请求被拒绝`);
        if (gen !== this.generation) {
          return { ok: false, error: '连接已切换，请同步历史后确认发送结果。' };
        }
        useRuntimeStore.getState().updateChat((prev) => ({
          ...prev,
          submitting: false,
          submitError: detail,
        }));
        useRuntimeStore.getState().appendLog('http', `<- ${detail}`);
        return { ok: false, error: detail };
      }

      if (!response.ok) {
        const detail = await extractErrorDetail(response, `HTTP ${response.status} 服务端异常`);
        if (gen !== this.generation) {
          return { ok: false, ambiguous: true, error: '连接已切换，请同步历史后确认。' };
        }
        useRuntimeStore.getState().updateChat((prev) => ({
          ...prev,
          submitting: false,
          needsReconcile: true,
          submitError: `${detail}；为避免重复发送，请先同步持久化历史后再重试。`,
        }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- HTTP ${response.status} /api/v1/chat/turns`);
        return { ok: false, ambiguous: true, error: detail };
      }

      const parsed: unknown = await response.json();
      if (gen !== this.generation) {
        return { ok: false, ambiguous: true, error: '连接已切换，请同步历史后确认。' };
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('受理响应格式无效');
      }
      const accepted = parsed as Partial<ChatTurnAccepted>;
      if (
        typeof accepted.turn_id !== 'string' ||
        typeof accepted.character_id !== 'string' ||
        typeof accepted.user_message_id !== 'string' ||
        typeof accepted.assistant_message_id !== 'string' ||
        !isProviderKind(accepted.provider) ||
        (accepted.llm_mode !== 'mock' &&
          accepted.llm_mode !== 'replay' &&
          accepted.llm_mode !== 'live')
      ) {
        throw new Error('受理响应缺少必要字段');
      }

      const validated = accepted as ChatTurnAccepted;
      const wasDoneBefore202 = Boolean(
        useRuntimeStore.getState().chat.bufferedTurns[validated.turn_id]?.done,
      );
      if (!wasDoneBefore202) {
        this.boundTurnGenById[validated.turn_id] = gen;
      }
      useRuntimeStore
        .getState()
        .updateChat((prev) => bindAcceptedTurn(prev, validated, message, new Date().toISOString()));
      useRuntimeStore
        .getState()
        .updateSnapshot((prev) => (prev ? { ...prev, active_provider: validated.provider } : prev));
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- HTTP 202 /api/v1/chat/turns (turn=${validated.turn_id.slice(0, 8)}, pack=${validated.character_id}, provider=${validated.provider})`,
        );

      if (wasDoneBefore202) {
        void this.reconcileFinishedTurn(validated.character_id);
      }
      return { ok: true };
    } catch (error) {
      if (gen !== this.generation) {
        return { ok: false, ambiguous: true, error: '连接已重置' };
      }
      const errText = error instanceof Error ? error.message : String(error);
      const messageText = `提交结果未确认（${errText}）；已保留草稿，请同步持久化历史后确认是否需要手动重发。`;
      useRuntimeStore.getState().updateChat((prev) => ({
        ...prev,
        submitting: false,
        needsReconcile: true,
        submitError: messageText,
      }));
      useRuntimeStore.getState().appendLog('http', `<- POST /api/v1/chat/turns 异常: ${errText}`);
      return { ok: false, ambiguous: true, error: messageText };
    } finally {
      if (gen === this.generation) {
        this.submittingTurn = false;
        if (useRuntimeStore.getState().chat.submitting) {
          useRuntimeStore.getState().updateChat((prev) => ({ ...prev, submitting: false }));
        }
      }
    }
  }

  async cancelChatTurn(turnId: string): Promise<void> {
    const runtime = this.resolved;
    if (!runtime || !turnId) {
      return;
    }
    const gen = this.generation;
    const store = useRuntimeStore.getState();
    const targetPackId = store.chat.boundTurns[turnId]?.characterId ?? this.selectedChatPackId;
    store.updateChat((prev) => markTurnCancelling(prev, turnId, true));
    store.appendLog('http', `-> POST /api/v1/chat/turns/${turnId.slice(0, 8)}/cancel`);

    try {
      const response = await fetch(
        `${runtime.config.http_base_url}/api/v1/chat/turns/${encodeURIComponent(turnId)}/cancel`,
        {
          method: 'POST',
          headers: {
            [TOKEN_HEADER]: runtime.config.auth_token,
          },
        },
      );
      if (gen !== this.generation) {
        return;
      }

      if (response.status === 404) {
        delete this.boundTurnGenById[turnId];
        useRuntimeStore.getState().updateChat((prev) => ({
          ...markTurnCancelling(prev, turnId, false),
          activeTurnId: prev.activeTurnId === turnId ? null : prev.activeTurnId,
          cancelNotice: '未找到该进行中的轮次（404），已重新同步持久化历史。',
        }));
        useRuntimeStore.getState().appendLog('http', '<- HTTP 404 /cancel');
        void this.reconcileChat(targetPackId);
        return;
      }

      if (!response.ok) {
        const detail = await extractErrorDetail(response, `HTTP ${response.status} 停止生成失败`);
        if (gen !== this.generation) {
          return;
        }
        useRuntimeStore.getState().updateChat((prev) => ({
          ...markTurnCancelling(prev, turnId, false),
          cancelNotice: detail,
        }));
        useRuntimeStore.getState().appendLog('http', `<- ${detail}`);
        return;
      }

      const parsed: unknown = await response.json();
      if (gen !== this.generation) {
        return;
      }
      const candidate = parsed as Partial<ChatTurnCancelResponse>;
      if (candidate.status !== 'cancelled' && candidate.status !== 'already_finished') {
        throw new Error('取消响应格式无效');
      }

      useRuntimeStore.getState().appendLog('http', `<- HTTP 200 /cancel (${candidate.status})`);
      if (candidate.status === 'already_finished') {
        delete this.boundTurnGenById[turnId];
        useRuntimeStore.getState().updateChat((prev) => ({
          ...markTurnCancelling(prev, turnId, false),
          activeTurnId: prev.activeTurnId === turnId ? null : prev.activeTurnId,
          cancelNotice: '该轮回复在停止前已结束，已同步最新记录。',
        }));
        void this.reconcileChat(targetPackId);
      } else {
        delete this.boundTurnGenById[turnId];
        useRuntimeStore.getState().updateChat((prev) => ({
          ...markTurnCancelling(prev, turnId, false),
          activeTurnId: prev.activeTurnId === turnId ? null : prev.activeTurnId,
          cancelNotice: '已停止当前生成。',
        }));
        if (targetPackId && targetPackId !== 'unavailable') {
          void this.reconcileFinishedTurn(targetPackId);
        }
      }
    } catch (error) {
      if (gen !== this.generation) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateChat((prev) => ({
        ...markTurnCancelling(prev, turnId, false),
        cancelNotice: `停止生成请求失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- /cancel 异常: ${message}`);
    }
  }

  async reconcileChat(packId?: string | null): Promise<boolean> {
    const gen = this.generation;
    const startSubmitEpoch = this.chatSubmitEpoch;
    const rawTargetPackId =
      packId ?? this.getCurrentActivePackId() ?? this.selectedChatPackId ?? null;
    const targetPackId =
      rawTargetPackId && rawTargetPackId !== 'unavailable' ? rawTargetPackId : null;
    if (
      this.activeReconcile &&
      this.activeReconcile.gen === gen &&
      this.activeReconcile.packId === targetPackId &&
      this.activeReconcile.submitEpoch === startSubmitEpoch
    ) {
      return this.activeReconcile.promise;
    }

    const entry: {
      gen: number;
      packId: string | null;
      submitEpoch: number;
      promise: Promise<boolean>;
    } = {
      gen,
      packId: targetPackId,
      submitEpoch: startSubmitEpoch,
      promise: Promise.resolve(false),
    };

    const promise = (async (): Promise<boolean> => {
      const initialReplaceSeq = targetPackId ? (this.chatReplaceSeqByPack[targetPackId] ?? 0) : 0;
      let historyOk = targetPackId
        ? await this.fetchChatMessages(targetPackId, {
            mode: 'replace',
            forceSelectionCheck: false,
          })
        : true;
      await Promise.all([this.fetchAiConfig(), this.refreshHealth(), this.fetchSystemStatus()]);
      while (
        !historyOk &&
        targetPackId &&
        gen === this.generation &&
        (this.chatReplaceSeqByPack[targetPackId] ?? 0) > initialReplaceSeq + 1
      ) {
        const currentReplaceSeq = this.chatReplaceSeqByPack[targetPackId] ?? 0;
        const inFlight = this.inFlightReplaceFetchByPack[targetPackId];
        if (inFlight && inFlight.gen === gen && inFlight.seq > initialReplaceSeq + 1) {
          historyOk = await inFlight.promise;
          continue;
        }
        const succeeded = this.lastSucceededChatReplaceSeqByPack[targetPackId];
        historyOk = Boolean(
          succeeded && succeeded.gen === gen && succeeded.seq === currentReplaceSeq,
        );
        break;
      }
      if (gen !== this.generation) {
        return false;
      }
      const currentActivePack = this.getCurrentActivePackId();
      const latestPackReady =
        !targetPackId ||
        ((!currentActivePack || currentActivePack === targetPackId) &&
          this.loadedChatPackGen[targetPackId] === gen);
      if (historyOk && latestPackReady) {
        const hasNewerSubmit = this.chatSubmitEpoch !== startSubmitEpoch;
        useRuntimeStore.getState().updateChat((prev) => {
          const liveTurnId =
            prev.activeTurnId &&
            this.boundTurnGenById[prev.activeTurnId] === gen &&
            prev.boundTurns[prev.activeTurnId]?.status === 'streaming'
              ? prev.activeTurnId
              : null;
          const liveBoundTurn = liveTurnId ? prev.boundTurns[liveTurnId] : null;
          const finalized = finalizeOrphanedStreamingTurns(prev);
          const nextBoundTurns = liveBoundTurn
            ? { ...finalized.boundTurns, [liveBoundTurn.turnId]: liveBoundTurn }
            : finalized.boundTurns;
          return {
            ...finalized,
            boundTurns: nextBoundTurns,
            activeTurnId: liveTurnId,
            needsReconcile: hasNewerSubmit ? prev.needsReconcile : false,
            submitting: this.submittingTurn ? prev.submitting : false,
            submitError: hasNewerSubmit || this.submittingTurn ? prev.submitError : null,
          };
        });
        return true;
      }
      return false;
    })().finally(() => {
      if (this.activeReconcile === entry) {
        this.activeReconcile = null;
      }
    });

    entry.promise = promise;
    this.activeReconcile = entry;
    return promise;
  }

  private async reconcileFinishedTurn(characterId: string): Promise<void> {
    const viewingPack = this.getCurrentActivePackId() ?? this.selectedChatPackId ?? null;
    const tasks: Array<Promise<unknown>> = [this.fetchAiConfig(), this.refreshHealth()];
    if (this.resolved?.windowRole === 'workbench') {
      tasks.push(this.fetchSystemStatus());
    }
    if (viewingPack === characterId) {
      tasks.push(
        this.fetchChatMessages(characterId, { mode: 'replace', forceSelectionCheck: false }),
      );
    }
    await Promise.all(tasks);
  }

  async fetchAiConfig(): Promise<AiConfigResponse | null> {
    const runtime = this.resolved;
    if (!runtime) {
      return null;
    }
    const gen = this.generation;
    const seq = ++this.aiConfigSeq;
    const store = useRuntimeStore.getState();
    store.setAiConfigLoading(true);

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/ai/config`, {
        method: 'GET',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
        },
      });
      if (gen !== this.generation || seq !== this.aiConfigSeq) {
        return null;
      }
      if (response.status === 401 || response.status === 403) {
        const message = '认证令牌失效或无权访问 AI 配置，请检查配置并重启 DAAM。';
        useRuntimeStore.getState().setAiConfigError(message);
        useRuntimeStore.getState().setPhase('auth_failed', message);
        useRuntimeStore
          .getState()
          .appendLog('http', `<- GET /api/v1/ai/config 被拒绝 (${response.status})`);
        return null;
      }
      if (!response.ok) {
        throw new Error(
          await extractErrorDetail(response, `HTTP ${response.status} 获取 AI 配置失败`),
        );
      }
      const cfg = parseAiConfigResponse(await response.json());
      if (gen !== this.generation || seq !== this.aiConfigSeq) {
        return null;
      }
      useRuntimeStore.getState().setAiConfig(cfg);
      useRuntimeStore.getState().setAiConfigError(null);
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- GET /api/v1/ai/config (mode=${cfg.llm_mode}, light=${cfg.today_usage.light_calls}/${cfg.daily_cap.light})`,
        );
      return cfg;
    } catch (error) {
      if (gen !== this.generation || seq !== this.aiConfigSeq) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().setAiConfigError(message);
      useRuntimeStore.getState().appendLog('http', `<- GET /api/v1/ai/config 失败: ${message}`);
      return null;
    } finally {
      if (gen === this.generation && seq === this.aiConfigSeq) {
        useRuntimeStore.getState().setAiConfigLoading(false);
      }
    }
  }

  async updateAiConfig(payload: AiConfigUpdateRequest): Promise<{ ok: boolean; error?: string }> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    if (!runtime) {
      return { ok: false, error: '运行期配置尚未就绪，无法保存设置。' };
    }

    const gen = this.generation;
    store.setAiConfigSaving(true);
    store.setAiConfigError(null);

    const body: Record<string, unknown> = {};
    if (payload.fallback_enabled !== undefined) {
      body.fallback_enabled = payload.fallback_enabled;
    }
    if (payload.openai_compat_base_url !== undefined) {
      body.openai_compat_base_url = payload.openai_compat_base_url;
    }
    if (payload.openai_compat_model !== undefined) {
      body.openai_compat_model = payload.openai_compat_model;
    }
    if (payload.agy_timeout_seconds !== undefined) {
      body.agy_timeout_seconds = payload.agy_timeout_seconds;
    }
    let keyAction = 'unchanged';
    if (Object.prototype.hasOwnProperty.call(payload, 'openai_compat_api_key')) {
      body.openai_compat_api_key = payload.openai_compat_api_key ?? null;
      keyAction = payload.openai_compat_api_key ? 'updated' : 'deleted';
    }

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/ai/config`, {
        method: 'PUT',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (gen !== this.generation) {
        return { ok: false, error: '连接已切换，请重试保存。' };
      }
      if (!response.ok) {
        const raw = await extractErrorDetail(response, `HTTP ${response.status} 保存 AI 配置失败`);
        const msg = response.status === 503 ? '系统密钥环当前不可用，未能保存或删除密钥。' : raw;
        useRuntimeStore.getState().setAiConfigError(msg);
        useRuntimeStore
          .getState()
          .appendLog('http', `<- PUT /api/v1/ai/config 失败: HTTP ${response.status}`);
        return { ok: false, error: msg };
      }

      const cfg = parseAiConfigResponse(await response.json());
      if (gen !== this.generation) {
        return { ok: false, error: '连接已切换' };
      }
      this.aiConfigSeq += 1;
      useRuntimeStore.getState().setAiConfig(cfg);
      useRuntimeStore.getState().setAiConfigError(null);
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- PUT /api/v1/ai/config (fallback=${cfg.fallback_enabled}, timeout=${cfg.agy_timeout_seconds}s, key=${keyAction})`,
        );
      return { ok: true };
    } catch (error) {
      if (gen !== this.generation) {
        return { ok: false, error: '连接已重置' };
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().setAiConfigError(message);
      useRuntimeStore.getState().appendLog('http', `<- PUT /api/v1/ai/config 异常: ${message}`);
      return { ok: false, error: message };
    } finally {
      if (gen === this.generation) {
        useRuntimeStore.getState().setAiConfigSaving(false);
      }
    }
  }

  async testAiFallback(): Promise<TestFallbackResponse | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    if (!runtime) {
      store.setAiConfigError('运行期配置尚未就绪，无法测试备用通道。');
      return null;
    }
    if (this.fallbackProbeInFlight || store.fallbackProbeLoading) {
      return null;
    }

    const gen = this.generation;
    this.fallbackProbeInFlight = true;
    store.setFallbackProbeLoading(true);
    store.setAiConfigError(null);

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/ai/test-fallback`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
        },
      });
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        throw new Error(
          await extractErrorDetail(response, `HTTP ${response.status} 测试备用通道失败`),
        );
      }
      const parsed: unknown = await response.json();
      if (gen !== this.generation) {
        return null;
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('备用通道测试响应格式无效');
      }
      const candidate = parsed as Partial<TestFallbackResponse>;
      if (typeof candidate.ok !== 'boolean' || typeof candidate.message !== 'string') {
        throw new Error('备用通道测试响应缺少必要字段');
      }
      const result: TestFallbackResponse = {
        ok: candidate.ok,
        latency_ms: candidate.latency_ms ?? null,
        model: candidate.model ?? null,
        error_code: candidate.error_code ?? null,
        message: candidate.message,
      };
      useRuntimeStore.getState().setFallbackProbeResult({
        ...result,
        checkedAt: new Date().toISOString(),
      });
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- POST /api/v1/ai/test-fallback (ok=${result.ok}, code=${result.error_code ?? 'none'}, ms=${result.latency_ms ?? '-'})`,
        );
      void this.fetchAiConfig();
      return result;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().setAiConfigError(message);
      useRuntimeStore
        .getState()
        .appendLog('http', `<- POST /api/v1/ai/test-fallback 异常: ${message}`);
      return null;
    } finally {
      if (gen === this.generation) {
        this.fallbackProbeInFlight = false;
        useRuntimeStore.getState().setFallbackProbeLoading(false);
      }
    }
  }

  async fetchTodayOverview(date?: string | null): Promise<TodayOverviewResponse | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    if (date !== undefined) {
      store.updateToday((prev) => ({
        ...prev,
        explicitDate: date,
      }));
    }
    if (!runtime) {
      return null;
    }

    const gen = this.generation;
    const seq = ++this.todaySeq;
    const targetDate = date !== undefined ? date : useRuntimeStore.getState().today.explicitDate;
    useRuntimeStore.getState().updateToday((prev) => ({
      ...prev,
      loading: true,
    }));

    const query = targetDate ? `?date=${encodeURIComponent(targetDate)}` : '';
    const url = `${runtime.config.http_base_url}/api/v1/today${query}`;

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
        },
      });
      if (gen !== this.generation || seq !== this.todaySeq) {
        return null;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          loading: false,
          error: message,
        }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- GET /api/v1/today 失败 (HTTP ${response.status})`);
        return null;
      }

      const parsed: unknown = await response.json();
      if (gen !== this.generation || seq !== this.todaySeq) {
        return null;
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('今日概览响应不是有效 JSON 对象');
      }
      const candidate = parsed as Partial<TodayOverviewResponse>;
      if (
        typeof candidate.date !== 'string' ||
        !Array.isArray(candidate.tasks) ||
        !Array.isArray(candidate.time_blocks) ||
        !Array.isArray(candidate.routines)
      ) {
        throw new Error('今日概览响应缺少必要字段');
      }
      const overview = candidate as TodayOverviewResponse;
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        overview,
        loading: false,
        error: null,
      }));
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- GET /api/v1/today (date=${overview.date}, tasks=${overview.tasks.length}, blocks=${overview.time_blocks.length}, routines=${overview.routines.length})`,
        );
      return overview;
    } catch (error) {
      if (gen !== this.generation || seq !== this.todaySeq) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        loading: false,
        error: `获取今日日程失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- GET /api/v1/today 异常: ${message}`);
      return null;
    }
  }

  async fetchRoutines(): Promise<Routine[] | null> {
    const runtime = this.resolved;
    if (!runtime) {
      return null;
    }

    const gen = this.generation;
    const seq = ++this.routinesSeq;
    useRuntimeStore.getState().updateToday((prev) => ({
      ...prev,
      routinesLoading: true,
    }));

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/routines`, {
        method: 'GET',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
        },
      });
      if (gen !== this.generation || seq !== this.routinesSeq) {
        return null;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          routinesLoading: false,
          error: message,
        }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- GET /api/v1/routines 失败 (HTTP ${response.status})`);
        return null;
      }

      const parsed: unknown = await response.json();
      if (gen !== this.generation || seq !== this.routinesSeq) {
        return null;
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('例程列表响应不是有效 JSON 对象');
      }
      const candidate = parsed as Partial<RoutineListResponse>;
      if (!Array.isArray(candidate.routines)) {
        throw new Error('例程列表响应缺少 routines 字段');
      }
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        allRoutines: candidate.routines as Routine[],
        routinesLoading: false,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- GET /api/v1/routines (count=${candidate.routines.length})`);
      return candidate.routines;
    } catch (error) {
      if (gen !== this.generation || seq !== this.routinesSeq) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        routinesLoading: false,
        error: `获取例程列表失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- GET /api/v1/routines 异常: ${message}`);
      return null;
    }
  }

  async createTask(payload: TaskCreateRequest): Promise<Task | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = 'task:create';
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法创建任务。' }));
      return null;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return null;
    }

    const body: TaskCreateRequest = {
      title: payload.title,
      ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
      ...(payload.priority !== undefined ? { priority: payload.priority } : {}),
      ...(payload.due_date !== undefined ? { due_date: payload.due_date } : {}),
      ...(payload.estimated_minutes !== undefined
        ? { estimated_minutes: payload.estimated_minutes }
        : {}),
    };

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null, notice: null }));

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/tasks`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- POST /api/v1/tasks 失败 (HTTP ${response.status})`);
        return null;
      }
      const created = (await response.json()) as Task;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore
        .getState()
        .appendLog('http', `<- POST /api/v1/tasks (id=${created.id.slice(0, 8)})`);
      await this.fetchTodayOverview();
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: '已添加任务。',
        }));
      }
      return created;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `创建任务失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- POST /api/v1/tasks 异常: ${message}`);
      return null;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  async updateTask(taskId: string, changes: TaskUpdateRequest): Promise<Task | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = `task:${taskId}`;
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法更新任务。' }));
      return null;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return null;
    }

    const body: TaskUpdateRequest = {
      ...(changes.title !== undefined ? { title: changes.title } : {}),
      ...(changes.notes !== undefined ? { notes: changes.notes } : {}),
      ...(changes.status !== undefined ? { status: changes.status } : {}),
      ...(changes.priority !== undefined ? { priority: changes.priority } : {}),
      ...(changes.due_date !== undefined ? { due_date: changes.due_date } : {}),
      ...(changes.estimated_minutes !== undefined
        ? { estimated_minutes: changes.estimated_minutes }
        : {}),
    };

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null }));

    try {
      const response = await fetch(
        `${runtime.config.http_base_url}/api/v1/tasks/${encodeURIComponent(taskId)}`,
        {
          method: 'PATCH',
          headers: {
            [TOKEN_HEADER]: runtime.config.auth_token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
      );
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog(
            'http',
            `<- PATCH /api/v1/tasks/${taskId.slice(0, 8)} 失败 (HTTP ${response.status})`,
          );
        if (response.status === 404) {
          void this.fetchTodayOverview();
        }
        return null;
      }
      const updated = (await response.json()) as Task;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- PATCH /api/v1/tasks/${taskId.slice(0, 8)} (status=${updated.status})`,
        );
      await this.fetchTodayOverview();
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: '已更新任务。',
        }));
      }
      return updated;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `更新任务失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- PATCH /api/v1/tasks 异常: ${message}`);
      return null;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  async deleteTask(taskId: string): Promise<boolean> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = `task:${taskId}`;
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法删除任务。' }));
      return false;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return false;
    }

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null }));

    try {
      const response = await fetch(
        `${runtime.config.http_base_url}/api/v1/tasks/${encodeURIComponent(taskId)}`,
        {
          method: 'DELETE',
          headers: {
            [TOKEN_HEADER]: runtime.config.auth_token,
          },
        },
      );
      if (gen !== this.generation) {
        return false;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog(
            'http',
            `<- DELETE /api/v1/tasks/${taskId.slice(0, 8)} 失败 (HTTP ${response.status})`,
          );
        if (response.status === 404) {
          void this.fetchTodayOverview();
        }
        return false;
      }
      const marker = (await response.json()) as SoftDeleteResponse;
      if (gen !== this.generation) {
        return false;
      }
      useRuntimeStore
        .getState()
        .appendLog('http', `<- DELETE /api/v1/tasks/${marker.id.slice(0, 8)}`);
      await this.fetchTodayOverview();
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: '已删除任务。',
        }));
      }
      return true;
    } catch (error) {
      if (gen !== this.generation) {
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `删除任务失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- DELETE /api/v1/tasks 异常: ${message}`);
      return false;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  async createTimeBlock(payload: TimeBlockCreateRequest): Promise<TimeBlock | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = 'block:create';
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法创建时间块。' }));
      return null;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return null;
    }

    const body: TimeBlockCreateRequest = {
      title: payload.title,
      start_at: payload.start_at,
      end_at: payload.end_at,
      ...(payload.task_id !== undefined ? { task_id: payload.task_id } : {}),
      ...(payload.category !== undefined ? { category: payload.category } : {}),
    };

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null, notice: null }));

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/time-blocks`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- POST /api/v1/time-blocks 失败 (HTTP ${response.status})`);
        return null;
      }
      const created = (await response.json()) as TimeBlock;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore
        .getState()
        .appendLog('http', `<- POST /api/v1/time-blocks (id=${created.id.slice(0, 8)})`);
      await this.fetchTodayOverview();
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: '已添加时间块。',
        }));
      }
      return created;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `创建时间块失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- POST /api/v1/time-blocks 异常: ${message}`);
      return null;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  async updateTimeBlock(
    blockId: string,
    changes: TimeBlockUpdateRequest,
  ): Promise<TimeBlock | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = `block:${blockId}`;
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法更新时间块。' }));
      return null;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return null;
    }

    const body: TimeBlockUpdateRequest = {
      ...(changes.task_id !== undefined ? { task_id: changes.task_id } : {}),
      ...(changes.title !== undefined ? { title: changes.title } : {}),
      ...(changes.start_at !== undefined ? { start_at: changes.start_at } : {}),
      ...(changes.end_at !== undefined ? { end_at: changes.end_at } : {}),
      ...(changes.status !== undefined ? { status: changes.status } : {}),
      ...(changes.category !== undefined ? { category: changes.category } : {}),
    };

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null }));

    try {
      const response = await fetch(
        `${runtime.config.http_base_url}/api/v1/time-blocks/${encodeURIComponent(blockId)}`,
        {
          method: 'PATCH',
          headers: {
            [TOKEN_HEADER]: runtime.config.auth_token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
      );
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog(
            'http',
            `<- PATCH /api/v1/time-blocks/${blockId.slice(0, 8)} 失败 (HTTP ${response.status})`,
          );
        if (response.status === 404) {
          void this.fetchTodayOverview();
        }
        return null;
      }
      const updated = (await response.json()) as TimeBlock;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- PATCH /api/v1/time-blocks/${blockId.slice(0, 8)} (status=${updated.status})`,
        );
      await this.fetchTodayOverview();
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: '已更新时间块。',
        }));
      }
      return updated;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `更新时间块失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- PATCH /api/v1/time-blocks 异常: ${message}`);
      return null;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  async deleteTimeBlock(blockId: string): Promise<boolean> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = `block:${blockId}`;
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法删除时间块。' }));
      return false;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return false;
    }

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null }));

    try {
      const response = await fetch(
        `${runtime.config.http_base_url}/api/v1/time-blocks/${encodeURIComponent(blockId)}`,
        {
          method: 'DELETE',
          headers: {
            [TOKEN_HEADER]: runtime.config.auth_token,
          },
        },
      );
      if (gen !== this.generation) {
        return false;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog(
            'http',
            `<- DELETE /api/v1/time-blocks/${blockId.slice(0, 8)} 失败 (HTTP ${response.status})`,
          );
        if (response.status === 404) {
          void this.fetchTodayOverview();
        }
        return false;
      }
      const marker = (await response.json()) as SoftDeleteResponse;
      if (gen !== this.generation) {
        return false;
      }
      useRuntimeStore
        .getState()
        .appendLog('http', `<- DELETE /api/v1/time-blocks/${marker.id.slice(0, 8)}`);
      await this.fetchTodayOverview();
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: '已删除时间块。',
        }));
      }
      return true;
    } catch (error) {
      if (gen !== this.generation) {
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `删除时间块失败：${message}`,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- DELETE /api/v1/time-blocks 异常: ${message}`);
      return false;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  async createRoutine(payload: RoutineCreateRequest): Promise<Routine | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = 'routine:create';
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法创建例程。' }));
      return null;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return null;
    }

    const body: RoutineCreateRequest = {
      slug: payload.slug,
      title: payload.title,
      category: payload.category,
      target_unit: payload.target_unit,
      ...(payload.daily_target !== undefined ? { daily_target: payload.daily_target } : {}),
      ...(payload.weekly_shields_allowed !== undefined
        ? { weekly_shields_allowed: payload.weekly_shields_allowed }
        : {}),
      ...(payload.active !== undefined ? { active: payload.active } : {}),
    };

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null, notice: null }));

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/routines`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- POST /api/v1/routines 失败 (HTTP ${response.status})`);
        return null;
      }
      const created = (await response.json()) as Routine;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore.getState().appendLog('http', `<- POST /api/v1/routines (${created.slug})`);
      await Promise.all([this.fetchTodayOverview(), this.fetchRoutines()]);
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: `已创建习惯例程「${created.title}」。`,
        }));
      }
      return created;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `创建例程失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- POST /api/v1/routines 异常: ${message}`);
      return null;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  async updateRoutine(routineId: string, changes: RoutineUpdateRequest): Promise<Routine | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = `routine:${routineId}`;
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法更新例程。' }));
      return null;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return null;
    }

    const body: RoutineUpdateRequest = {
      ...(changes.title !== undefined ? { title: changes.title } : {}),
      ...(changes.target_unit !== undefined ? { target_unit: changes.target_unit } : {}),
      ...(changes.daily_target !== undefined ? { daily_target: changes.daily_target } : {}),
      ...(changes.weekly_shields_allowed !== undefined
        ? { weekly_shields_allowed: changes.weekly_shields_allowed }
        : {}),
      ...(changes.active !== undefined ? { active: changes.active } : {}),
    };

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null }));

    try {
      const response = await fetch(
        `${runtime.config.http_base_url}/api/v1/routines/${encodeURIComponent(routineId)}`,
        {
          method: 'PATCH',
          headers: {
            [TOKEN_HEADER]: runtime.config.auth_token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
      );
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- PATCH /api/v1/routines 失败 (HTTP ${response.status})`);
        if (response.status === 404) {
          void Promise.all([this.fetchTodayOverview(), this.fetchRoutines()]);
        }
        return null;
      }
      const updated = (await response.json()) as Routine;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore
        .getState()
        .appendLog('http', `<- PATCH /api/v1/routines (${updated.slug}, active=${updated.active})`);
      await Promise.all([this.fetchTodayOverview(), this.fetchRoutines()]);
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: `已更新例程「${updated.title}」。`,
        }));
      }
      return updated;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `更新例程失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- PATCH /api/v1/routines 异常: ${message}`);
      return null;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  async deleteRoutine(routineId: string): Promise<boolean> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = `routine:${routineId}`;
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法删除例程。' }));
      return false;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return false;
    }

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null }));

    try {
      const response = await fetch(
        `${runtime.config.http_base_url}/api/v1/routines/${encodeURIComponent(routineId)}`,
        {
          method: 'DELETE',
          headers: {
            [TOKEN_HEADER]: runtime.config.auth_token,
          },
        },
      );
      if (gen !== this.generation) {
        return false;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- DELETE /api/v1/routines 失败 (HTTP ${response.status})`);
        if (response.status === 404) {
          void Promise.all([this.fetchTodayOverview(), this.fetchRoutines()]);
        }
        return false;
      }
      await response.json();
      if (gen !== this.generation) {
        return false;
      }
      useRuntimeStore
        .getState()
        .appendLog('http', `<- DELETE /api/v1/routines (${routineId.slice(0, 12)})`);
      await Promise.all([this.fetchTodayOverview(), this.fetchRoutines()]);
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: '已删除例程。',
        }));
      }
      return true;
    } catch (error) {
      if (gen !== this.generation) {
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `删除例程失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- DELETE /api/v1/routines 异常: ${message}`);
      return false;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  async submitHabitCheckIn(options: {
    routine: Routine;
    entryDate: string;
    entryType: HabitEntryType;
    value?: number;
    note?: string;
    retryPending?: boolean;
  }): Promise<HabitCheckInResponse | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const { routine, entryDate, entryType } = options;
    const mutKey = `habit:${pendingCheckInSlotKey(routine.id, entryDate)}`;
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法提交打卡。' }));
      return null;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return null;
    }

    const rawValue = options.value ?? 1;
    const rawNote = options.note ?? '';
    const isMultiCount = entryType === 'check_in' && routine.daily_target > 1;
    let payload: HabitCheckInRequest;

    if (isMultiCount) {
      const prepared = prepareMultiCheckInAttempt(
        store.today.pendingCheckIns,
        routine.id,
        entryDate,
        rawValue,
        rawNote,
        undefined,
        Boolean(options.retryPending),
      );
      store.updateToday((prev) => ({
        ...prev,
        error: null,
        pendingCheckIns: prepared.nextPending,
      }));
      payload = {
        routine_id: routine.id,
        entry_date: entryDate,
        entry_type: entryType,
        value: prepared.attempt.value,
        note: prepared.attempt.note,
        client_key: prepared.attempt.clientKey,
      };
    } else {
      store.updateToday((prev) => ({ ...prev, error: null }));
      payload = {
        routine_id: routine.id,
        entry_date: entryDate,
        entry_type: entryType,
        value: rawValue,
        note: rawNote,
      };
    }

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/habits/check-in`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (gen !== this.generation) {
        if (isMultiCount) {
          useRuntimeStore.getState().updateToday((prev) => ({
            ...prev,
            pendingCheckIns: markPendingCheckInError(
              prev.pendingCheckIns,
              routine.id,
              entryDate,
              '连接已重置，可保留原次标识继续重试打卡。',
            ),
          }));
        }
        return null;
      }

      if (!response.ok) {
        const friendly = describeTodayHttpError(response.status, await readJsonDetail(response));
        const shouldClearPending =
          response.status === 404 ||
          response.status === 422 ||
          response.status === 401 ||
          response.status === 403;
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          error: friendly,
          pendingCheckIns: isMultiCount
            ? shouldClearPending
              ? clearPendingCheckIn(prev.pendingCheckIns, routine.id, entryDate)
              : markPendingCheckInError(prev.pendingCheckIns, routine.id, entryDate, friendly)
            : prev.pendingCheckIns,
        }));
        useRuntimeStore
          .getState()
          .appendLog(
            'http',
            `<- POST /api/v1/habits/check-in 失败 (HTTP ${response.status}, type=${entryType})`,
          );
        if (response.status === 404 || response.status === 409) {
          void this.fetchTodayOverview();
        }
        return null;
      }

      const result = (await response.json()) as HabitCheckInResponse;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        pendingCheckIns: isMultiCount
          ? clearPendingCheckIn(prev.pendingCheckIns, routine.id, entryDate)
          : prev.pendingCheckIns,
      }));
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- POST /api/v1/habits/check-in (${routine.slug}, type=${entryType}, total=${result.today_total})`,
        );
      await this.fetchTodayOverview();
      if (gen === this.generation) {
        const typeLabel = HABIT_ENTRY_TYPE_LABELS[entryType];
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: `已记录「${routine.title}」${typeLabel}（当日累计 ${result.today_total}/${routine.daily_target} ${routine.target_unit}，连续 ${result.streak_days} 天）。`,
        }));
      }
      return result;
    } catch (error) {
      if (gen !== this.generation) {
        if (isMultiCount) {
          useRuntimeStore.getState().updateToday((prev) => ({
            ...prev,
            pendingCheckIns: markPendingCheckInError(
              prev.pendingCheckIns,
              routine.id,
              entryDate,
              '会话已切换，可保留原次标识继续重试打卡。',
            ),
          }));
        }
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      const friendly = `提交打卡失败：${message}`;
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: friendly,
        pendingCheckIns: isMultiCount
          ? markPendingCheckInError(prev.pendingCheckIns, routine.id, entryDate, friendly)
          : prev.pendingCheckIns,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- POST /api/v1/habits/check-in 异常: ${message}`);
      return null;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  clearPendingHabitCheckIn(routineId: string, entryDate: string): void {
    useRuntimeStore.getState().updateToday((prev) => ({
      ...prev,
      pendingCheckIns: clearPendingCheckIn(prev.pendingCheckIns, routineId, entryDate),
    }));
  }

  async undoHabitEntry(entryId: string): Promise<boolean> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    const mutKey = `entry:${entryId}`;
    if (!runtime) {
      store.updateToday((prev) => ({ ...prev, error: '运行期配置尚未就绪，无法撤销记录。' }));
      return false;
    }
    if (store.today.mutatingKeys[mutKey]) {
      return false;
    }

    const gen = this.generation;
    this.setTodayMutating(mutKey, true);
    store.updateToday((prev) => ({ ...prev, error: null }));

    try {
      const response = await fetch(
        `${runtime.config.http_base_url}/api/v1/habits/entries/${encodeURIComponent(entryId)}`,
        {
          method: 'DELETE',
          headers: {
            [TOKEN_HEADER]: runtime.config.auth_token,
          },
        },
      );
      if (gen !== this.generation) {
        return false;
      }
      if (!response.ok) {
        const message = describeTodayHttpError(response.status, await readJsonDetail(response));
        useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: message }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- DELETE /api/v1/habits/entries 失败 (HTTP ${response.status})`);
        if (response.status === 404) {
          void this.fetchTodayOverview();
        }
        return false;
      }
      await response.json();
      if (gen !== this.generation) {
        return false;
      }
      useRuntimeStore.getState().appendLog('http', '<- DELETE /api/v1/habits/entries');
      await this.fetchTodayOverview();
      if (gen === this.generation) {
        useRuntimeStore.getState().updateToday((prev) => ({
          ...prev,
          notice: '已撤销该条打卡记录。',
        }));
      }
      return true;
    } catch (error) {
      if (gen !== this.generation) {
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateToday((prev) => ({
        ...prev,
        error: `撤销记录失败：${message}`,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- DELETE /api/v1/habits/entries 异常: ${message}`);
      return false;
    } finally {
      if (gen === this.generation) {
        this.setTodayMutating(mutKey, false);
      }
    }
  }

  private setTodayMutating(key: string, busy: boolean): void {
    useRuntimeStore.getState().updateToday((prev) => {
      const next = { ...prev.mutatingKeys };
      if (busy) {
        next[key] = true;
      } else {
        delete next[key];
      }
      return {
        ...prev,
        mutatingKeys: next,
      };
    });
  }

  private scheduleTodayRefresh(includeRoutines: boolean): void {
    if (includeRoutines) {
      this.pendingRoutineRefresh = true;
    }
    if (this.todayRefreshTimer !== null) {
      return;
    }
    const gen = this.generation;
    this.todayRefreshTimer = window.setTimeout(() => {
      this.todayRefreshTimer = null;
      const refreshRoutines = this.pendingRoutineRefresh;
      this.pendingRoutineRefresh = false;
      if (gen !== this.generation || !this.resolved) {
        return;
      }
      void this.fetchTodayOverview();
      if (refreshRoutines) {
        void this.fetchRoutines();
      }
    }, 40);
  }

  async fetchSystemStatus(): Promise<SystemStatusResponse | null> {
    const runtime = this.resolved;
    if (!runtime) {
      return null;
    }

    const gen = this.generation;
    const seq = ++this.systemStatusSeq;
    useRuntimeStore.getState().updateOps((prev) => ({
      ...prev,
      statusLoading: true,
    }));

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/system/status`, {
        method: 'GET',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
        },
      });
      if (gen !== this.generation || seq !== this.systemStatusSeq) {
        return null;
      }
      if (!response.ok) {
        const message = describeOpsHttpError(
          'status',
          response.status,
          await readJsonDetail(response),
        );
        useRuntimeStore.getState().updateOps((prev) => ({
          ...prev,
          statusLoading: false,
          statusError: message,
        }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- GET /api/v1/system/status 失败 (HTTP ${response.status})`);
        return null;
      }

      const parsed: unknown = await response.json();
      if (gen !== this.generation || seq !== this.systemStatusSeq) {
        return null;
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('系统状态响应不是有效 JSON 对象');
      }
      const candidate = parsed as Partial<SystemStatusResponse>;
      if (
        (candidate.runtime_health !== 'green' &&
          candidate.runtime_health !== 'yellow' &&
          candidate.runtime_health !== 'red') ||
        !isKillSwitchMode(candidate.kill_switch_mode) ||
        typeof candidate.safe_mode !== 'boolean' ||
        !isProviderKind(candidate.active_provider) ||
        !Array.isArray(candidate.issues) ||
        !candidate.daily_cap ||
        !candidate.today_usage
      ) {
        throw new Error('系统状态响应缺少必要字段');
      }

      const status = candidate as SystemStatusResponse;
      const store = useRuntimeStore.getState();
      store.updateOps((prev) => ({
        ...prev,
        systemStatus: status,
        statusLoading: false,
        statusError: null,
      }));
      store.updateSnapshot((prev) =>
        prev
          ? {
              ...prev,
              runtime_health: status.runtime_health,
              kill_switch_mode: status.kill_switch_mode,
              safe_mode: status.safe_mode,
              llm_mode: status.llm_mode,
              active_provider: status.active_provider,
              active_pack_id: status.active_pack_id,
            }
          : prev,
      );
      store.appendLog(
        'http',
        `<- GET /api/v1/system/status (health=${status.runtime_health}, safe=${status.safe_mode}, kill=${status.kill_switch_mode}, issues=${status.issues.length})`,
      );
      return status;
    } catch (error) {
      if (gen !== this.generation || seq !== this.systemStatusSeq) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        statusLoading: false,
        statusError: `获取系统状态失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- GET /api/v1/system/status 异常: ${message}`);
      return null;
    }
  }

  async setKillSwitchMode(mode: KillSwitchMode): Promise<KillSwitchUpdateResponse | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    if (!runtime) {
      store.updateOps((prev) => ({
        ...prev,
        killSwitchError: '运行期配置尚未就绪，无法切换总闸。',
      }));
      return null;
    }
    if (store.ops.killSwitchSaving) {
      return null;
    }

    const gen = this.generation;
    store.updateOps((prev) => ({
      ...prev,
      killSwitchSaving: true,
      killSwitchError: null,
      killSwitchNotice: null,
    }));

    const body: KillSwitchUpdateRequest = { mode };

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/system/kill-switch`, {
        method: 'PUT',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeOpsHttpError(
          'kill_switch',
          response.status,
          await readJsonDetail(response),
        );
        useRuntimeStore.getState().updateOps((prev) => ({
          ...prev,
          killSwitchSaving: false,
          killSwitchError: message,
        }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- PUT /api/v1/system/kill-switch 失败 (HTTP ${response.status})`);
        return null;
      }

      const updated = (await response.json()) as KillSwitchUpdateResponse;
      if (gen !== this.generation) {
        return null;
      }
      const current = useRuntimeStore.getState();
      current.updateSnapshot((prev) =>
        prev
          ? {
              ...prev,
              runtime_health: updated.runtime_health,
              kill_switch_mode: updated.kill_switch_mode,
              ...(updated.kill_switch_mode === 'kill' ? { active_provider: 'l0_template' } : {}),
            }
          : prev,
      );
      current.updateOps((prev) => ({
        ...prev,
        killSwitchSaving: false,
        killSwitchError: null,
        killSwitchNotice: `运行模式已确认切换为：${KILL_SWITCH_LABELS[updated.kill_switch_mode]}`,
      }));
      current.appendLog(
        'http',
        `<- PUT /api/v1/system/kill-switch (mode=${updated.kill_switch_mode}, health=${updated.runtime_health})`,
      );
      void Promise.all([this.fetchSystemStatus(), this.fetchAiConfig(), this.refreshHealth()]);
      return updated;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        killSwitchSaving: false,
        killSwitchError: `切换运行总闸失败：${message}`,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- PUT /api/v1/system/kill-switch 异常: ${message}`);
      return null;
    }
  }

  async fetchBackups(): Promise<BackupListResponse | null> {
    const runtime = this.resolved;
    if (!runtime) {
      return null;
    }

    const gen = this.generation;
    const seq = ++this.backupsSeq;
    useRuntimeStore.getState().updateOps((prev) => ({
      ...prev,
      backupsLoading: true,
    }));

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/ops/backups`, {
        method: 'GET',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
        },
      });
      if (gen !== this.generation || seq !== this.backupsSeq) {
        return null;
      }
      if (!response.ok) {
        const message = describeOpsHttpError(
          'backups',
          response.status,
          await readJsonDetail(response),
        );
        useRuntimeStore.getState().updateOps((prev) => ({
          ...prev,
          backupsLoading: false,
          backupsError: message,
        }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- GET /api/v1/ops/backups 失败 (HTTP ${response.status})`);
        return null;
      }

      const parsed: unknown = await response.json();
      if (gen !== this.generation || seq !== this.backupsSeq) {
        return null;
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('备份列表响应不是有效 JSON 对象');
      }
      const candidate = parsed as Partial<BackupListResponse>;
      if (!candidate.retention_policy || !Array.isArray(candidate.backups)) {
        throw new Error('备份列表响应缺少必要字段');
      }
      const result = candidate as BackupListResponse;
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        backups: result.backups,
        retentionPolicy: result.retention_policy,
        backupsLoading: false,
        backupsError: null,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- GET /api/v1/ops/backups (count=${result.backups.length})`);
      return result;
    } catch (error) {
      if (gen !== this.generation || seq !== this.backupsSeq) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        backupsLoading: false,
        backupsError: `获取备份列表失败：${message}`,
      }));
      useRuntimeStore.getState().appendLog('http', `<- GET /api/v1/ops/backups 异常: ${message}`);
      return null;
    }
  }

  async runBackup(kind: BackupKind = 'manual'): Promise<BackupRecord | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    if (!runtime) {
      store.updateOps((prev) => ({ ...prev, backupsError: '运行期配置尚未就绪，无法执行备份。' }));
      return null;
    }
    if (store.ops.backupRunning) {
      return null;
    }

    const gen = this.generation;
    store.updateOps((prev) => ({
      ...prev,
      backupRunning: true,
      backupsError: null,
      backupNotice: null,
    }));

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/ops/backups/run`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ kind }),
      });
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeOpsHttpError(
          'backups',
          response.status,
          await readJsonDetail(response),
        );
        useRuntimeStore.getState().updateOps((prev) => ({
          ...prev,
          backupRunning: false,
          backupsError: message,
        }));
        useRuntimeStore
          .getState()
          .appendLog('http', `<- POST /api/v1/ops/backups/run 失败 (HTTP ${response.status})`);
        return null;
      }

      const record = (await response.json()) as BackupRecord;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- POST /api/v1/ops/backups/run (kind=${record.backup_kind}, ok=${record.quick_check_ok})`,
        );
      await Promise.all([this.fetchBackups(), this.fetchSystemStatus()]);
      if (gen === this.generation) {
        useRuntimeStore.getState().updateOps((prev) => ({
          ...prev,
          backupRunning: false,
          backupNotice: `已完成${BACKUP_KIND_LABELS[record.backup_kind]}并通过 quick_check 校验。`,
        }));
      }
      return record;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        backupRunning: false,
        backupsError: `执行热备失败：${message}`,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- POST /api/v1/ops/backups/run 异常: ${message}`);
      return null;
    }
  }

  async exportSnapshot(options: {
    keyMode: SnapshotKeyMode;
    passphrase?: string;
    outputPath?: string;
  }): Promise<SnapshotExportResponse | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    if (!runtime) {
      store.updateOps((prev) => ({
        ...prev,
        snapshotExportError: '运行期配置尚未就绪，无法导出加密快照。',
      }));
      return null;
    }
    if (store.ops.snapshotExporting) {
      return null;
    }

    const body: SnapshotExportRequest = {
      key_mode: options.keyMode,
    };
    if (options.keyMode === 'passphrase' && options.passphrase) {
      body.passphrase = options.passphrase;
    }
    const trimmedOutput = options.outputPath?.trim();
    if (trimmedOutput) {
      body.output_path = trimmedOutput;
    }

    const gen = this.generation;
    store.updateOps((prev) => ({
      ...prev,
      snapshotExporting: true,
      snapshotExportError: null,
    }));

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/ops/snapshot/export`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeOpsHttpError(
          'snapshot_export',
          response.status,
          await readJsonDetail(response),
        );
        useRuntimeStore.getState().updateOps((prev) => ({
          ...prev,
          snapshotExporting: false,
          snapshotExportError: message,
        }));
        useRuntimeStore
          .getState()
          .appendLog(
            'http',
            `<- POST /api/v1/ops/snapshot/export 失败 (HTTP ${response.status}, mode=${options.keyMode})`,
          );
        return null;
      }

      const result = (await response.json()) as SnapshotExportResponse;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        snapshotExporting: false,
        lastExport: result,
        snapshotExportError: null,
      }));
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- POST /api/v1/ops/snapshot/export (mode=${result.key_mode}, ver=${result.schema_ver}, file=${result.filename})`,
        );
      void this.fetchSystemStatus();
      return result;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        snapshotExporting: false,
        snapshotExportError: `导出加密快照异常：${message}`,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- POST /api/v1/ops/snapshot/export 异常: ${message}`);
      return null;
    }
  }

  async importSnapshot(options: {
    inputPath: string;
    passphrase?: string;
    dryRun: boolean;
  }): Promise<SnapshotImportResponse | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    if (!runtime) {
      store.updateOps((prev) => ({
        ...prev,
        snapshotImportError: '运行期配置尚未就绪，无法导入加密快照。',
      }));
      return null;
    }
    if (store.ops.snapshotImporting) {
      return null;
    }

    const body: SnapshotImportRequest = {
      input_path: options.inputPath.trim(),
      dry_run: options.dryRun,
    };
    if (options.passphrase && options.passphrase.length > 0) {
      body.passphrase = options.passphrase;
    }

    const gen = this.generation;
    store.updateOps((prev) => ({
      ...prev,
      snapshotImporting: true,
      snapshotImportError: null,
    }));

    try {
      const response = await fetch(`${runtime.config.http_base_url}/api/v1/ops/snapshot/import`, {
        method: 'POST',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeOpsHttpError(
          'snapshot_import',
          response.status,
          await readJsonDetail(response),
        );
        useRuntimeStore.getState().updateOps((prev) => ({
          ...prev,
          snapshotImporting: false,
          lastImportPreview: null,
          snapshotImportError: message,
        }));
        useRuntimeStore
          .getState()
          .appendLog(
            'http',
            `<- POST /api/v1/ops/snapshot/import 失败 (HTTP ${response.status}, dry_run=${options.dryRun})`,
          );
        return null;
      }

      const result = (await response.json()) as SnapshotImportResponse;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        snapshotImporting: false,
        snapshotImportError: null,
        lastImportPreview: options.dryRun ? result : null,
        lastImportApplied: options.dryRun ? prev.lastImportApplied : result,
      }));
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- POST /api/v1/ops/snapshot/import (dry_run=${result.dry_run}, ver=${result.schema_ver}, records=${result.total_records})`,
        );

      if (!options.dryRun) {
        this.loadedChatPackGen = {};
        const activeOrSelectedPack =
          this.getCurrentActivePackId() ?? this.selectedChatPackId ?? null;
        const refreshes: Array<Promise<unknown>> = [
          this.fetchTodayOverview(),
          this.fetchRoutines(),
          this.fetchSystemStatus(),
          this.fetchBackups(),
          this.fetchAiConfig(),
        ];
        if (activeOrSelectedPack && activeOrSelectedPack !== 'unavailable') {
          refreshes.push(
            this.fetchChatMessages(activeOrSelectedPack, {
              mode: 'replace',
              forceSelectionCheck: false,
            }),
          );
        }
        await Promise.all(refreshes);
      }
      return result;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        snapshotImporting: false,
        lastImportPreview: null,
        snapshotImportError: `导入加密快照异常：${message}`,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- POST /api/v1/ops/snapshot/import 异常: ${message}`);
      return null;
    }
  }

  async exportDiagnostics(): Promise<DiagnosticsExportResponse | null> {
    const runtime = this.resolved;
    const store = useRuntimeStore.getState();
    if (!runtime) {
      store.updateOps((prev) => ({
        ...prev,
        diagnosticsError: '运行期配置尚未就绪，无法导出诊断包。',
      }));
      return null;
    }
    if (store.ops.diagnosticsExporting) {
      return null;
    }

    const gen = this.generation;
    store.updateOps((prev) => ({
      ...prev,
      diagnosticsExporting: true,
      diagnosticsError: null,
    }));

    try {
      const response = await fetch(
        `${runtime.config.http_base_url}/api/v1/ops/diagnostics/export`,
        {
          method: 'POST',
          headers: {
            [TOKEN_HEADER]: runtime.config.auth_token,
          },
        },
      );
      if (gen !== this.generation) {
        return null;
      }
      if (!response.ok) {
        const message = describeOpsHttpError(
          'diagnostics',
          response.status,
          await readJsonDetail(response),
        );
        useRuntimeStore.getState().updateOps((prev) => ({
          ...prev,
          diagnosticsExporting: false,
          diagnosticsError: message,
        }));
        useRuntimeStore
          .getState()
          .appendLog(
            'http',
            `<- POST /api/v1/ops/diagnostics/export 失败 (HTTP ${response.status})`,
          );
        return null;
      }

      const result = (await response.json()) as DiagnosticsExportResponse;
      if (gen !== this.generation) {
        return null;
      }
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        diagnosticsExporting: false,
        lastDiagnostics: result,
        diagnosticsError: null,
      }));
      useRuntimeStore
        .getState()
        .appendLog(
          'http',
          `<- POST /api/v1/ops/diagnostics/export (files=${result.included_files.length}, bytes=${result.size_bytes})`,
        );
      return result;
    } catch (error) {
      if (gen !== this.generation) {
        return null;
      }
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().updateOps((prev) => ({
        ...prev,
        diagnosticsExporting: false,
        diagnosticsError: `导出脱敏诊断包失败：${message}`,
      }));
      useRuntimeStore
        .getState()
        .appendLog('http', `<- POST /api/v1/ops/diagnostics/export 异常: ${message}`);
      return null;
    }
  }

  private async fetchHealth(gen: number, runtime: ResolvedWindowRuntime): Promise<boolean> {
    const store = useRuntimeStore.getState();
    const url = `${runtime.config.http_base_url}/health`;
    store.appendLog('http', `GET ${url} (带 ${TOKEN_HEADER}: [REDACTED])`);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          [TOKEN_HEADER]: runtime.config.auth_token,
        },
      });
    } catch (error) {
      if (gen !== this.generation) {
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      store.setPhase('disconnected', `HTTP /health 请求失败：${message}`);
      store.appendLog('http', `<- HTTP 网络错误: ${message}`);
      return false;
    }

    if (gen !== this.generation) {
      return false;
    }

    if (response.status === 401 || response.status === 403) {
      let detail = `HTTP ${response.status} 鉴权被拒绝`;
      try {
        const body = (await response.json()) as { detail?: string };
        if (body && typeof body.detail === 'string') {
          detail = `HTTP ${response.status}: ${body.detail}`;
        }
      } catch {
        // Keep status summary when response body is unreadable.
      }
      store.setPhase('auth_failed', detail);
      store.appendLog('http', `<- ${detail}（已停止，等待手动重试）`);
      return false;
    }

    if (!response.ok) {
      store.setPhase('disconnected', `HTTP /health 返回异常状态 ${response.status}`);
      store.appendLog('http', `<- HTTP ${response.status}`);
      return false;
    }

    let payload: HealthResponse;
    try {
      const parsed: unknown = await response.json();
      if (gen !== this.generation) {
        return false;
      }
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('响应体不是有效 JSON 对象');
      }
      const candidate = parsed as Record<string, unknown>;
      if (candidate.status !== 'ok' && candidate.status !== 'shutting_down') {
        throw new Error(`status 字段无效 (${String(candidate.status)})`);
      }
      if (candidate.protocol_version !== 'm0-v1') {
        throw new Error(`protocol_version 不匹配 (${String(candidate.protocol_version)})`);
      }
      if (
        candidate.llm_mode !== 'mock' &&
        candidate.llm_mode !== 'replay' &&
        candidate.llm_mode !== 'live'
      ) {
        throw new Error(`llm_mode 字段无效 (${String(candidate.llm_mode)})`);
      }
      payload = {
        status: candidate.status,
        protocol_version: candidate.protocol_version,
        llm_mode: candidate.llm_mode,
        active_provider: isProviderKind(candidate.active_provider)
          ? candidate.active_provider
          : undefined,
        safe_mode: typeof candidate.safe_mode === 'boolean' ? candidate.safe_mode : undefined,
        kill_switch_mode: isKillSwitchMode(candidate.kill_switch_mode)
          ? candidate.kill_switch_mode
          : undefined,
        active_pack_id:
          typeof candidate.active_pack_id === 'string' ? candidate.active_pack_id : undefined,
      };
    } catch (error) {
      if (gen !== this.generation) {
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      store.setPhase('disconnected', `HTTP /health 响应解析失败：${message}`);
      store.appendLog('http', `<- HTTP ${response.status} /health 响应解析失败: ${message}`);
      return false;
    }

    store.setHealth({
      ...payload,
      httpStatus: response.status,
      checkedAt: new Date().toISOString(),
    });
    store.appendLog(
      'http',
      `<- HTTP ${response.status} status=${payload.status} llm_mode=${payload.llm_mode}`,
    );

    if (payload.status === 'shutting_down') {
      store.setShutdownInfo({
        reason: 'app_exit',
        closeCode: null,
        ts: new Date().toISOString(),
      });
      store.setPhase('stopped', '后端已进入关停状态');
      return false;
    }

    return true;
  }

  private openWebSocket(gen: number, runtime: ResolvedWindowRuntime): void {
    const parsed = new URL(runtime.config.ws_url);
    if (parsed.search !== '') {
      useRuntimeStore.getState().setPhase('ipc_error', '禁止在 WebSocket URL 中携带查询参数');
      return;
    }

    const store = useRuntimeStore.getState();
    store.appendLog('sys', `连接 WebSocket ${runtime.config.ws_url}`);
    const socket = new WebSocket(runtime.config.ws_url);
    this.socket = socket;

    socket.onopen = () => {
      if (gen !== this.generation) {
        socket.close(1000);
        return;
      }
      const authFrame: ClientMessage = {
        type: 'auth',
        token: runtime.config.auth_token,
        window: runtime.windowRole,
      };
      socket.send(JSON.stringify(authFrame));
      useRuntimeStore
        .getState()
        .appendLog('ws-out', `-> auth (window=${runtime.windowRole}, token=[REDACTED])`);
    };

    socket.onmessage = (event) => {
      if (gen !== this.generation || typeof event.data !== 'string') {
        return;
      }
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        useRuntimeStore.getState().appendLog('ws-in', '<- 收到无法解析的 WebSocket JSON');
        return;
      }
      this.handleServerMessage(gen, runtime, socket, message);
    };

    socket.onerror = () => {
      if (gen !== this.generation) {
        return;
      }
      useRuntimeStore.getState().appendLog('sys', 'WebSocket 传输层发生错误');
    };

    socket.onclose = (event) => {
      if (gen !== this.generation) {
        return;
      }
      if (this.shutdownTimer !== null) {
        window.clearTimeout(this.shutdownTimer);
        this.shutdownTimer = null;
      }
      if (this.socket === socket) {
        this.socket = null;
      }

      const current = useRuntimeStore.getState();
      current.appendLog(
        'sys',
        `ws:close code=${event.code}${event.reason ? ` reason=${event.reason}` : ''}`,
      );
      if (current.chat.activeTurnId !== null || current.chat.submitting) {
        current.updateChat((prev) => ({
          ...prev,
          activeTurnId: null,
          submitting: false,
          needsReconcile: true,
        }));
      }
      this.boundTurnGenById = {};

      if (this.shutdownSeen || event.code === 1001) {
        const previous = current.shutdownInfo;
        current.setShutdownInfo({
          reason: previous?.reason ?? 'app_exit',
          closeCode: event.code,
          ts: previous?.ts ?? new Date().toISOString(),
        });
        current.setPhase('stopped', `后端已停止（关闭码 ${event.code}）`);
        return;
      }

      if (event.code === 4001 || event.code === 4003) {
        const label =
          event.code === 4001
            ? 'WebSocket 首帧鉴权失败或超时 (4001)'
            : 'WebSocket 来源/参数被拒绝 (4003)';
        current.setPhase('auth_failed', `${label}，请检查令牌与配置后手动重试`);
        return;
      }

      if (current.phase !== 'auth_failed') {
        current.setPhase('disconnected', `WebSocket 连接已断开（关闭码 ${event.code}）`);
      }
    };
  }

  private handleServerMessage(
    gen: number,
    runtime: ResolvedWindowRuntime,
    socket: WebSocket,
    message: ServerMessage,
  ): void {
    if (gen !== this.generation) {
      return;
    }
    const store = useRuntimeStore.getState();

    switch (message.type) {
      case 'auth_ok': {
        if (runtime.windowRole === 'workbench' && store.chat.needsReconcile) {
          this.pendingReconnectReconcile = true;
        }
        store.setConnected(message.connection_id);
        store.appendLog(
          'ws-in',
          `<- auth_ok (window=${message.window}, conn=${message.connection_id.slice(0, 8)})`,
        );
        const readyFrame: ClientMessage = {
          type: 'window.ready',
          window: runtime.windowRole,
        };
        socket.send(JSON.stringify(readyFrame));
        store.appendLog('ws-out', `-> window.ready (window=${runtime.windowRole})`);
        void this.fetchPacks();
        if (runtime.windowRole === 'workbench') {
          void this.fetchAiConfig();
          void this.fetchTodayOverview();
          void this.fetchRoutines();
          void this.fetchSystemStatus();
          void this.fetchBackups();
        }
        break;
      }
      case 'state.snapshot': {
        store.setSnapshot({
          avatar_state: message.avatar_state,
          active_pack_id: message.active_pack_id,
          runtime_health: message.runtime_health,
          kill_switch_mode: message.kill_switch_mode,
          llm_mode: message.llm_mode,
          active_bubble: message.active_bubble,
          safe_mode: message.safe_mode,
          active_provider: message.active_provider,
        });
        const cachedPack = store.packs.find(
          (pack) => pack.id === message.active_pack_id && pack.valid && pack.manifest,
        );
        if (cachedPack?.manifest) {
          store.applySwitchedPack(message.active_pack_id, cachedPack.manifest);
        } else if (message.active_pack_id === 'unavailable') {
          useRuntimeStore.setState({ activeManifest: null });
        }
        store.bumpBubbleSyncSeq();
        store.appendLog(
          'ws-in',
          `<- state.snapshot (pack=${message.active_pack_id}, avatar=${message.avatar_state}, llm=${message.llm_mode})`,
        );
        if (
          runtime.windowRole === 'workbench' &&
          (this.pendingReconnectReconcile || useRuntimeStore.getState().chat.needsReconcile)
        ) {
          const reconcilePack =
            message.active_pack_id !== 'unavailable'
              ? message.active_pack_id
              : this.getCurrentActivePackId();
          void this.reconcileChat(reconcilePack);
          this.pendingReconnectReconcile = false;
        }
        break;
      }
      case 'avatar.state_changed': {
        store.updateSnapshot((prev) => (prev ? { ...prev, avatar_state: message.state } : prev));
        store.appendLog(
          'ws-in',
          `<- avatar.state_changed (${message.state}${message.reason ? `, ${message.reason}` : ''})`,
        );
        break;
      }
      case 'bubble.show': {
        store.updateSnapshot((prev) => (prev ? { ...prev, active_bubble: message.bubble } : prev));
        store.bumpBubbleSyncSeq();
        store.appendLog('ws-in', `<- bubble.show (${message.bubble.bubble_id})`);
        break;
      }
      case 'bubble.dismiss': {
        store.updateSnapshot((prev) => {
          if (!prev) {
            return prev;
          }
          if (
            message.bubble_id &&
            prev.active_bubble &&
            prev.active_bubble.bubble_id !== message.bubble_id
          ) {
            return prev;
          }
          return { ...prev, active_bubble: null };
        });
        store.bumpBubbleSyncSeq();
        store.appendLog('ws-in', '<- bubble.dismiss');
        break;
      }
      case 'pack.switched': {
        store.updateSnapshot((prev) =>
          prev ? { ...prev, active_pack_id: message.pack_id } : prev,
        );
        const cachedPack = store.packs.find(
          (pack) => pack.id === message.pack_id && pack.valid && pack.manifest,
        );
        if (cachedPack?.manifest) {
          store.applySwitchedPack(message.pack_id, cachedPack.manifest);
        }
        store.appendLog(
          'ws-in',
          `<- pack.switched (${message.pack_id}, prev=${message.previous_pack_id ?? '-'})`,
        );
        void this.fetchPacks();
        break;
      }
      case 'system.health_changed': {
        store.updateSnapshot((prev) =>
          prev
            ? {
                ...prev,
                runtime_health: message.status,
                kill_switch_mode: message.kill_switch_mode,
                ...(message.kill_switch_mode === 'kill' ? { active_provider: 'l0_template' } : {}),
              }
            : prev,
        );
        store.appendLog(
          'ws-in',
          `<- system.health_changed (${message.status}, mode=${message.kill_switch_mode})`,
        );
        if (runtime.windowRole === 'workbench') {
          void this.fetchSystemStatus();
          void this.fetchAiConfig();
          void this.refreshHealth();
        }
        break;
      }
      case 'pong': {
        store.setLastPongTs(message.ts);
        store.appendLog('ws-in', `<- pong (${message.ts})`);
        break;
      }
      case 'error': {
        store.setFeedback({
          code: message.code,
          message: message.message,
          requestId: message.request_id,
          ts: message.ts,
        });
        store.appendLog('ws-in', `<- error (${message.code}): ${message.message}`);
        break;
      }
      case 'system.shutdown': {
        this.shutdownSeen = true;
        store.setShutdownInfo({
          reason: message.reason,
          closeCode: null,
          ts: message.ts,
        });
        store.setPhase('stopped', `收到关停通知 (${message.reason})，正在结束会话`);
        store.appendLog('ws-in', `<- system.shutdown (reason=${message.reason})`);
        // Wait briefly for the server's 1001 close frame instead of closing locally with 1000.
        this.shutdownTimer = window.setTimeout(() => {
          this.shutdownTimer = null;
          if (gen === this.generation && this.socket === socket) {
            socket.close(1000);
          }
        }, 1200);
        break;
      }
      case 'workbench.navigate': {
        store.setWorkbenchRoute(message.route, {
          highlightId: message.highlight_id ?? null,
          ts: message.ts,
        });
        store.appendLog('ws-in', `<- workbench.navigate (${message.route})`);
        break;
      }
      case 'chat.delta': {
        const boundBefore = useRuntimeStore.getState().chat.boundTurns[message.turn_id] ?? null;
        store.updateChat((prev) => bufferOrApplyChatDelta(prev, message));
        if (
          boundBefore &&
          boundBefore.characterId === useRuntimeStore.getState().snapshot?.active_pack_id
        ) {
          store.updateSnapshot((prev) =>
            prev ? { ...prev, active_provider: message.provider } : prev,
          );
        }
        store.appendLog(
          'ws-in',
          `<- chat.delta (turn=${message.turn_id.slice(0, 8)}#${message.seq}, provider=${message.provider})`,
        );
        break;
      }
      case 'chat.done': {
        delete this.boundTurnGenById[message.turn_id];
        const boundBefore = useRuntimeStore.getState().chat.boundTurns[message.turn_id] ?? null;
        store.updateChat((prev) => bufferOrApplyChatDone(prev, message));
        store.updateSnapshot((prev) =>
          prev ? { ...prev, active_provider: message.provider } : prev,
        );
        store.appendLog(
          'ws-in',
          `<- chat.done (turn=${message.turn_id.slice(0, 8)}, status=${message.status}, provider=${message.provider}${message.fallback_reason ? `, reason=${message.fallback_reason}` : ''})`,
        );
        if (boundBefore) {
          void this.reconcileFinishedTurn(boundBefore.characterId);
        } else if (!this.submittingTurn && runtime.windowRole === 'workbench') {
          void this.fetchAiConfig();
          const currentPack = this.getCurrentActivePackId() ?? this.selectedChatPackId;
          if (currentPack && currentPack !== 'unavailable') {
            void this.fetchChatMessages(currentPack, { mode: 'replace' });
          }
        }
        break;
      }
      case 'today.updated': {
        store.appendLog('ws-in', `<- today.updated (${message.entity}:${message.action})`);
        if (runtime.windowRole === 'workbench') {
          const currentToday = useRuntimeStore.getState().today;
          const effectiveDate = currentToday.explicitDate ?? currentToday.overview?.date ?? null;
          if (shouldRefreshTodayOnEvent(message, effectiveDate)) {
            this.scheduleTodayRefresh(message.entity === 'routine');
          }
        }
        break;
      }
    }
  }

  private sendFrame(frame: ClientMessage, logText: string): void {
    const store = useRuntimeStore.getState();
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      store.setFeedback({
        code: 'not_connected',
        message: 'WebSocket 尚未处于已连接状态，无法发送指令。',
        ts: new Date().toISOString(),
      });
      return;
    }
    this.socket.send(JSON.stringify(frame));
    store.appendLog('ws-out', logText);
  }

  private teardownSocket(): void {
    if (this.shutdownTimer !== null) {
      window.clearTimeout(this.shutdownTimer);
      this.shutdownTimer = null;
    }
    if (this.todayRefreshTimer !== null) {
      window.clearTimeout(this.todayRefreshTimer);
      this.todayRefreshTimer = null;
    }
    this.pendingRoutineRefresh = false;
    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) {
        sock.close(1000);
      }
    }
  }
}

export const runtimeSession = new RuntimeSession();
