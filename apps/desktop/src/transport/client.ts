import {
  resolveWindowRuntime,
  RuntimeResolutionError,
  type ResolvedWindowRuntime,
} from '../config/runtimeConfig';
import { useRuntimeStore } from '../store/runtimeStore';
import type { ClientMessage, HealthResponse, ServerMessage } from '../types/protocol';

const TOKEN_HEADER = 'X-DAAM-Token';

class RuntimeSession {
  private socket: WebSocket | null = null;
  private resolved: ResolvedWindowRuntime | null = null;
  private generation = 0;
  private requestSeq = 1;
  private shutdownSeen = false;
  private shutdownTimer: number | null = null;

  async start(): Promise<void> {
    const gen = ++this.generation;
    this.teardownSocket();
    this.shutdownSeen = false;

    const store = useRuntimeStore.getState();
    store.resetForConnect();
    store.appendLog('sys', '正在解析窗口角色与运行期配置');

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

  dispose(): void {
    this.generation += 1;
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
    if (!this.resolved) {
      store.setUnauthProbe({
        httpStatus: null,
        corsReadable: false,
        detail: '尚未解析后端地址，无法发起无令牌诊断。',
        checkedAt: new Date().toISOString(),
      });
      return;
    }

    const url = `${this.resolved.config.http_base_url}/health`;
    store.appendLog('http', `GET ${url} (无 ${TOKEN_HEADER} 诊断)`);

    try {
      const response = await fetch(url, { method: 'GET' });
      let detail = `HTTP ${response.status}`;
      let corsReadable = false;
      try {
        const body = (await response.json()) as { detail?: string };
        corsReadable = true;
        if (body && typeof body.detail === 'string') {
          detail = body.detail;
        }
      } catch {
        corsReadable = false;
      }

      const checkedAt = new Date().toISOString();
      store.setUnauthProbe({
        httpStatus: response.status,
        corsReadable,
        detail,
        checkedAt,
      });
      store.appendLog(
        'http',
        `<- HTTP ${response.status} (CORS 可读=${corsReadable ? '是' : '否'}, detail=${detail})`,
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      store.setUnauthProbe({
        httpStatus: null,
        corsReadable: false,
        detail: `网络或 CORS 拦截: ${detail}`,
        checkedAt: new Date().toISOString(),
      });
      store.appendLog('http', `<- 无令牌探测异常: ${detail}`);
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

  sendPetInteract(action: 'poke' | 'click' = 'poke'): void {
    const requestId = `pet-${this.requestSeq++}`;
    this.sendFrame(
      { type: 'pet.interact', action, request_id: requestId },
      `-> pet.interact (${action}, ${requestId})`,
    );
  }

  sendBubbleAction(bubbleId = 'm0-placeholder', actionId = 'ack'): void {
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
        });
        store.appendLog(
          'ws-in',
          `<- state.snapshot (pack=${message.active_pack_id}, avatar=${message.avatar_state}, llm=${message.llm_mode})`,
        );
        break;
      }
      case 'avatar.state_changed': {
        store.updateSnapshot((prev) => (prev ? { ...prev, avatar_state: message.state } : prev));
        store.appendLog('ws-in', `<- avatar.state_changed (${message.state})`);
        break;
      }
      case 'bubble.show': {
        store.updateSnapshot((prev) => (prev ? { ...prev, active_bubble: message.bubble } : prev));
        store.appendLog('ws-in', `<- bubble.show (${message.bubble.bubble_id})`);
        break;
      }
      case 'bubble.dismiss': {
        store.updateSnapshot((prev) => (prev ? { ...prev, active_bubble: null } : prev));
        store.appendLog('ws-in', '<- bubble.dismiss');
        break;
      }
      case 'system.health_changed': {
        store.updateSnapshot((prev) =>
          prev
            ? {
                ...prev,
                runtime_health: message.status,
                kill_switch_mode: message.kill_switch_mode,
              }
            : prev,
        );
        store.appendLog('ws-in', `<- system.health_changed (${message.status})`);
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
        store.appendLog('ws-in', `<- workbench.navigate (${message.route})`);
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
