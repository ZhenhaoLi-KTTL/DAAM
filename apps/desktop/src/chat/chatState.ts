import type {
  ChatMessage,
  ChatMessagesResponse,
  ChatTurnAccepted,
  ChatTurnStatus,
  LlmMode,
  ProviderKind,
  ServerMessage,
} from '../types/protocol';

type ChatDeltaFrame = Extract<ServerMessage, { type: 'chat.delta' }>;
type ChatDoneFrame = Extract<ServerMessage, { type: 'chat.done' }>;

export interface PackChatBucket {
  messages: ChatMessage[];
  hasMore: boolean;
  loaded: boolean;
  loadingInitial: boolean;
  loadingOlder: boolean;
  error: string | null;
}

export interface TurnOutcome {
  status: ChatTurnStatus;
  fallbackReason: string | null;
  provider: ProviderKind | null;
  usage: {
    input_tokens?: number | null;
    output_tokens?: number | null;
  } | null;
}

export interface BufferedTurn {
  turnId: string;
  deltasBySeq: Record<number, string>;
  latestProvider: ProviderKind | null;
  done: ChatDoneFrame | null;
  updatedAtSeq: number;
}

export interface BoundTurn {
  turnId: string;
  characterId: string;
  userMessageId: string;
  assistantMessageId: string;
  userText: string;
  llmMode: LlmMode;
  provider: ProviderKind;
  deltasBySeq: Record<number, string>;
  assembledText: string;
  status: 'streaming' | ChatTurnStatus;
  fallbackReason: string | null;
  usage: {
    input_tokens?: number | null;
    output_tokens?: number | null;
  } | null;
  cancelling: boolean;
  acceptedAt: string;
  completedAt: string | null;
}

export interface VisibleChatItem {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  provider: ProviderKind | null;
  llmMode: LlmMode | null;
  createdAt: string;
  updatedHlc: string | null;
  streaming: boolean;
  cancelling: boolean;
  outcome: TurnOutcome | null;
  usage: {
    input_tokens?: number | null;
    output_tokens?: number | null;
  } | null;
}

export interface ChatState {
  byPack: Record<string, PackChatBucket>;
  boundTurns: Record<string, BoundTurn>;
  bufferedTurns: Record<string, BufferedTurn>;
  outcomesByMessageId: Record<string, TurnOutcome>;
  activeTurnId: string | null;
  submitting: boolean;
  needsReconcile: boolean;
  submitError: string | null;
  cancelNotice: string | null;
  nextBufferSeq: number;
}

const MAX_BUFFERED_TURNS = 16;

const REASON_DESCRIPTIONS: Record<string, string> = {
  offline_mode: '当前处于离线模式（mock / replay），未发起真实外部请求（0 额度消耗）。',
  safe_mode: '当前处于安全模式（DAAM_SAFE_MODE=1），已禁止外部模型调用并改用本地 L0 模板。',
  kill_switch: '物理总闸已设为停止（kill），已阻断外部模型请求并改用本地 L0 模板。',
  daily_cap_reached: '今日轻调用额度已达上限，已自动回退本地 L0 模板。',
  fallback_unconfigured: '备用 OpenAI 兼容通道的地址、模型或 API 密钥尚未配置完整。',
  fallback_disabled: '备用通道自动降级开关处于关闭状态。',
  keyring_unavailable: '系统密钥环当前不可用，无法读取或写入凭据。',
  http_401: '备用通道返回 401（鉴权失败），已停止探测且不会自动重试。',
  http_403: '备用通道返回 403（拒绝访问），已停止探测且不会自动重试。',
  http_429: '备用通道返回 429（触发限流），已停止探测且不会自动重试。',
  primary_unavailable: '本机未找到 Antigravity 可执行程序，已尝试降级通道。',
  primary_failed: '主通道返回失败状态，已按策略回退。',
  provider_timeout: '上游模型响应超时。',
  provider_failed: '上游提供方请求失败。',
  fallback_failed: '备用通道流式响应返回错误。',
  empty_response: '上游未返回有效内容。',
  incomplete_response: '上游流式输出提前结束，内容不完整。',
  invalid_response: '上游响应格式不符合预期。',
  tool_unavailable: '检测到工具调用事件，已按纯文本聊天策略终止该通道。',
  runtime_error: '运行期发生内部错误，已安全中止该轮响应。',
  persistence_failed: '助手回复写入本地数据库失败。',
};

export function describeAiReason(code: string | null | undefined): string {
  if (!code) {
    return '';
  }
  if (Object.prototype.hasOwnProperty.call(REASON_DESCRIPTIONS, code)) {
    return REASON_DESCRIPTIONS[code];
  }
  const httpMatch = /^http_(\d{3})$/.exec(code);
  if (httpMatch) {
    return `备用通道返回 HTTP ${httpMatch[1]}，请检查接口地址、模型名或访问权限。`;
  }
  return `运行状态码：${code}`;
}

export function createEmptyPackBucket(): PackChatBucket {
  return {
    messages: [],
    hasMore: false,
    loaded: false,
    loadingInitial: false,
    loadingOlder: false,
    error: null,
  };
}

export function createInitialChatState(): ChatState {
  return {
    byPack: {},
    boundTurns: {},
    bufferedTurns: {},
    outcomesByMessageId: {},
    activeTurnId: null,
    submitting: false,
    needsReconcile: false,
    submitError: null,
    cancelNotice: null,
    nextBufferSeq: 1,
  };
}

export function getPackBucket(state: ChatState, packId: string | null | undefined): PackChatBucket {
  if (!packId) {
    return createEmptyPackBucket();
  }
  return state.byPack[packId] ?? createEmptyPackBucket();
}

export function mergeChronologicalMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const message of existing) {
    byId.set(message.id, message);
  }
  for (const message of incoming) {
    byId.set(message.id, message);
  }
  const merged = Array.from(byId.values());
  merged.sort((a, b) => {
    if (a.updated_hlc !== b.updated_hlc) {
      return a.updated_hlc < b.updated_hlc ? -1 : 1;
    }
    if (a.created_at !== b.created_at) {
      return a.created_at < b.created_at ? -1 : 1;
    }
    if (a.id !== b.id) {
      return a.id < b.id ? -1 : 1;
    }
    return 0;
  });
  return merged;
}

export function assembleDeltas(deltasBySeq: Record<number, string>): string {
  const seqs = Object.keys(deltasBySeq)
    .map((key) => Number(key))
    .filter((seq) => Number.isInteger(seq) && seq >= 0)
    .sort((a, b) => a - b);
  let text = '';
  for (const seq of seqs) {
    text += deltasBySeq[seq];
  }
  return text;
}

function capBufferedTurns(
  bufferedTurns: Record<string, BufferedTurn>,
): Record<string, BufferedTurn> {
  const entries = Object.entries(bufferedTurns);
  if (entries.length <= MAX_BUFFERED_TURNS) {
    return bufferedTurns;
  }
  entries.sort((a, b) => b[1].updatedAtSeq - a[1].updatedAtSeq);
  return Object.fromEntries(entries.slice(0, MAX_BUFFERED_TURNS));
}

export function setPackBucketLoading(
  state: ChatState,
  packId: string,
  kind: 'initial' | 'older',
  loading: boolean,
): ChatState {
  const existing = getPackBucket(state, packId);
  return {
    ...state,
    byPack: {
      ...state.byPack,
      [packId]: {
        ...existing,
        loadingInitial: kind === 'initial' ? loading : existing.loadingInitial,
        loadingOlder: kind === 'older' ? loading : existing.loadingOlder,
        error: loading ? null : existing.error,
      },
    },
  };
}

export function setPackBucketError(state: ChatState, packId: string, error: string): ChatState {
  const existing = getPackBucket(state, packId);
  return {
    ...state,
    byPack: {
      ...state.byPack,
      [packId]: {
        ...existing,
        loadingInitial: false,
        loadingOlder: false,
        error,
      },
    },
  };
}

export function applyHistoryPage(
  state: ChatState,
  packId: string,
  response: ChatMessagesResponse,
  mode: 'replace' | 'prepend',
): ChatState {
  const targetPackId = response.character_id || packId;
  const existing = getPackBucket(state, targetPackId);
  const messages =
    mode === 'replace'
      ? mergeChronologicalMessages([], response.messages)
      : mergeChronologicalMessages(existing.messages, response.messages);

  const hasMore = response.has_more;

  const persistedIds = new Set(messages.map((item) => item.id));
  const nextBoundTurns: Record<string, BoundTurn> = {};
  let nextActiveTurnId = state.activeTurnId;

  for (const [turnId, bound] of Object.entries(state.boundTurns)) {
    if (bound.characterId === targetPackId && persistedIds.has(bound.assistantMessageId)) {
      if (nextActiveTurnId === turnId) {
        nextActiveTurnId = null;
      }
      continue;
    }
    nextBoundTurns[turnId] = bound;
  }

  return {
    ...state,
    byPack: {
      ...state.byPack,
      [targetPackId]: {
        messages,
        hasMore,
        loaded: true,
        loadingInitial: false,
        loadingOlder: false,
        error: null,
      },
    },
    boundTurns: nextBoundTurns,
    activeTurnId: nextActiveTurnId,
  };
}

export function bufferOrApplyChatDelta(state: ChatState, frame: ChatDeltaFrame): ChatState {
  const bound = state.boundTurns[frame.turn_id];
  if (bound) {
    if (bound.status !== 'streaming') {
      return state;
    }
    if (Object.prototype.hasOwnProperty.call(bound.deltasBySeq, frame.seq)) {
      return state;
    }
    const nextDeltas = {
      ...bound.deltasBySeq,
      [frame.seq]: frame.delta,
    };
    const updated: BoundTurn = {
      ...bound,
      provider: frame.provider,
      deltasBySeq: nextDeltas,
      assembledText: assembleDeltas(nextDeltas),
    };
    return {
      ...state,
      boundTurns: {
        ...state.boundTurns,
        [frame.turn_id]: updated,
      },
    };
  }

  const prevBuffer = state.bufferedTurns[frame.turn_id] ?? {
    turnId: frame.turn_id,
    deltasBySeq: {},
    latestProvider: null,
    done: null,
    updatedAtSeq: state.nextBufferSeq,
  };
  if (Object.prototype.hasOwnProperty.call(prevBuffer.deltasBySeq, frame.seq)) {
    return state;
  }
  const nextBuffered = capBufferedTurns({
    ...state.bufferedTurns,
    [frame.turn_id]: {
      ...prevBuffer,
      deltasBySeq: {
        ...prevBuffer.deltasBySeq,
        [frame.seq]: frame.delta,
      },
      latestProvider: frame.provider,
      updatedAtSeq: state.nextBufferSeq,
    },
  });
  return {
    ...state,
    bufferedTurns: nextBuffered,
    nextBufferSeq: state.nextBufferSeq + 1,
  };
}

export function bufferOrApplyChatDone(state: ChatState, frame: ChatDoneFrame): ChatState {
  const bound = state.boundTurns[frame.turn_id];
  if (bound) {
    const outcome: TurnOutcome = {
      status: frame.status,
      fallbackReason: frame.fallback_reason ?? null,
      provider: frame.provider,
      usage: frame.usage ?? null,
    };
    const updated: BoundTurn = {
      ...bound,
      provider: frame.provider,
      assembledText: frame.full_text,
      status: frame.status,
      fallbackReason: frame.fallback_reason ?? null,
      usage: frame.usage ?? null,
      cancelling: false,
      completedAt: frame.ts,
    };
    return {
      ...state,
      boundTurns: {
        ...state.boundTurns,
        [frame.turn_id]: updated,
      },
      outcomesByMessageId: {
        ...state.outcomesByMessageId,
        [bound.assistantMessageId]: outcome,
      },
      activeTurnId: state.activeTurnId === frame.turn_id ? null : state.activeTurnId,
    };
  }

  const prevBuffer = state.bufferedTurns[frame.turn_id] ?? {
    turnId: frame.turn_id,
    deltasBySeq: {},
    latestProvider: null,
    done: null,
    updatedAtSeq: state.nextBufferSeq,
  };
  const nextBuffered = capBufferedTurns({
    ...state.bufferedTurns,
    [frame.turn_id]: {
      ...prevBuffer,
      latestProvider: frame.provider,
      done: frame,
      updatedAtSeq: state.nextBufferSeq,
    },
  });
  return {
    ...state,
    bufferedTurns: nextBuffered,
    nextBufferSeq: state.nextBufferSeq + 1,
  };
}

export function finalizeOrphanedStreamingTurns(
  state: ChatState,
  reason = 'runtime_error',
): ChatState {
  const entries = Object.entries(state.boundTurns);
  const hasStreaming = entries.some(([, bound]) => bound.status === 'streaming');
  if (!hasStreaming) {
    return state;
  }
  const nextBoundTurns: Record<string, BoundTurn> = {};
  for (const [turnId, bound] of entries) {
    if (bound.status !== 'streaming') {
      nextBoundTurns[turnId] = bound;
      continue;
    }
    if (bound.assembledText.length === 0) {
      continue;
    }
    nextBoundTurns[turnId] = {
      ...bound,
      status: 'error',
      fallbackReason: bound.fallbackReason ?? reason,
      cancelling: false,
      completedAt: bound.completedAt ?? new Date().toISOString(),
    };
  }
  return {
    ...state,
    boundTurns: nextBoundTurns,
  };
}

export function bindAcceptedTurn(
  state: ChatState,
  accepted: ChatTurnAccepted,
  userText: string,
  acceptedAt: string,
): ChatState {
  const buffered = state.bufferedTurns[accepted.turn_id];
  const remainingBuffers = { ...state.bufferedTurns };
  delete remainingBuffers[accepted.turn_id];

  const deltasBySeq = buffered ? { ...buffered.deltasBySeq } : {};
  const done = buffered?.done ?? null;

  const bound: BoundTurn = done
    ? {
        turnId: accepted.turn_id,
        characterId: accepted.character_id,
        userMessageId: accepted.user_message_id,
        assistantMessageId: accepted.assistant_message_id,
        userText,
        llmMode: accepted.llm_mode,
        provider: done.provider,
        deltasBySeq,
        assembledText: done.full_text,
        status: done.status,
        fallbackReason: done.fallback_reason ?? null,
        usage: done.usage ?? null,
        cancelling: false,
        acceptedAt,
        completedAt: done.ts,
      }
    : {
        turnId: accepted.turn_id,
        characterId: accepted.character_id,
        userMessageId: accepted.user_message_id,
        assistantMessageId: accepted.assistant_message_id,
        userText,
        llmMode: accepted.llm_mode,
        provider: buffered?.latestProvider ?? accepted.provider,
        deltasBySeq,
        assembledText: assembleDeltas(deltasBySeq),
        status: 'streaming',
        fallbackReason: null,
        usage: null,
        cancelling: false,
        acceptedAt,
        completedAt: null,
      };

  const nextOutcomes = done
    ? {
        ...state.outcomesByMessageId,
        [accepted.assistant_message_id]: {
          status: done.status,
          fallbackReason: done.fallback_reason ?? null,
          provider: done.provider,
          usage: done.usage ?? null,
        },
      }
    : state.outcomesByMessageId;

  return {
    ...state,
    boundTurns: {
      ...state.boundTurns,
      [accepted.turn_id]: bound,
    },
    bufferedTurns: remainingBuffers,
    outcomesByMessageId: nextOutcomes,
    activeTurnId: done ? null : accepted.turn_id,
    submitting: false,
    submitError: null,
    cancelNotice: null,
  };
}

export function markTurnCancelling(
  state: ChatState,
  turnId: string,
  cancelling: boolean,
): ChatState {
  const bound = state.boundTurns[turnId];
  if (!bound || bound.cancelling === cancelling) {
    return state;
  }
  return {
    ...state,
    boundTurns: {
      ...state.boundTurns,
      [turnId]: {
        ...bound,
        cancelling,
      },
    },
  };
}

export function getVisibleChatItems(
  state: ChatState,
  packId: string | null | undefined,
): VisibleChatItem[] {
  if (!packId || packId === 'unavailable') {
    return [];
  }
  const bucket = getPackBucket(state, packId);
  const items: VisibleChatItem[] = [];
  const seenIds = new Set<string>();

  for (const msg of bucket.messages) {
    if (seenIds.has(msg.id)) {
      continue;
    }
    seenIds.add(msg.id);
    const outcome = state.outcomesByMessageId[msg.id] ?? null;
    items.push({
      id: msg.id,
      role: msg.role,
      content: msg.content,
      provider: outcome?.provider ?? msg.provider,
      llmMode: msg.llm_mode,
      createdAt: msg.created_at,
      updatedHlc: msg.updated_hlc,
      streaming: false,
      cancelling: false,
      outcome,
      usage:
        msg.input_tokens !== null || msg.output_tokens !== null
          ? { input_tokens: msg.input_tokens, output_tokens: msg.output_tokens }
          : (outcome?.usage ?? null),
    });
  }

  const packTurns = Object.values(state.boundTurns)
    .filter((turn) => turn.characterId === packId)
    .sort((a, b) => (a.acceptedAt < b.acceptedAt ? -1 : a.acceptedAt > b.acceptedAt ? 1 : 0));

  for (const turn of packTurns) {
    if (!seenIds.has(turn.userMessageId)) {
      seenIds.add(turn.userMessageId);
      items.push({
        id: turn.userMessageId,
        role: 'user',
        content: turn.userText,
        provider: null,
        llmMode: turn.llmMode,
        createdAt: turn.acceptedAt,
        updatedHlc: null,
        streaming: false,
        cancelling: false,
        outcome: null,
        usage: null,
      });
    }
    if (!seenIds.has(turn.assistantMessageId)) {
      seenIds.add(turn.assistantMessageId);
      const outcome: TurnOutcome | null =
        turn.status === 'streaming'
          ? null
          : {
              status: turn.status,
              fallbackReason: turn.fallbackReason,
              provider: turn.provider,
              usage: turn.usage,
            };
      items.push({
        id: turn.assistantMessageId,
        role: 'assistant',
        content: turn.assembledText,
        provider: turn.provider,
        llmMode: turn.llmMode,
        createdAt: turn.completedAt ?? turn.acceptedAt,
        updatedHlc: null,
        streaming: turn.status === 'streaming',
        cancelling: turn.cancelling,
        outcome,
        usage: turn.usage,
      });
    }
  }

  return items;
}
