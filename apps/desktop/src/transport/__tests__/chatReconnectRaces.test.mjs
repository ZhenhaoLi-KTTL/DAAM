import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(THIS_DIR, '../../..');
const SAMPLE_PACK_ID = 'daam-sample-lumen';

const SAMPLE_MANIFEST = {
  schema_version: 1,
  id: SAMPLE_PACK_ID,
  name: 'Lumen',
  display_name: 'Lumen (Sample)',
  version: '0.1.0',
  author: 'DAAM Team',
  license: 'MIT',
  is_sample: true,
  description: 'Public sample pack fixture',
  tags: ['sample'],
  theme: {
    accent_color: '#38bdf8',
    surface_color: '#0f172a',
    text_color: '#f8fafc',
    bubble_border_color: '#38bdf8',
  },
  avatar: {
    renderer: 'css_sprite',
    default_state: 'idle',
    fsm_states: {
      idle: { asset: null, frames: 1, fps: 1, loop: true, fallback_glyph: '[IDLE]' },
      listening: { asset: null, frames: 1, fps: 1, loop: true, fallback_glyph: '[LISTEN]' },
      thinking: { asset: null, frames: 1, fps: 1, loop: true, fallback_glyph: '[THINK]' },
      speaking: { asset: null, frames: 1, fps: 1, loop: true, fallback_glyph: '[SPEAK]' },
      happy: { asset: null, frames: 1, fps: 1, loop: true, fallback_glyph: '[HAPPY]' },
      concerned: { asset: null, frames: 1, fps: 1, loop: true, fallback_glyph: '[CARE]' },
      reminding: { asset: null, frames: 1, fps: 1, loop: true, fallback_glyph: '[NOTE]' },
      sleepy: { asset: null, frames: 1, fps: 1, loop: true, fallback_glyph: '[SLEEP]' },
    },
  },
  files: { persona: null, templates: null, voice: null, theme: null },
};

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.CONNECTING;
    this.sent = [];
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    MockWebSocket.instances.push(this);
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  close(code = 1000, reason = '') {
    if (this.readyState === MockWebSocket.CLOSED) {
      return;
    }
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) {
      this.onclose({ code, reason });
    }
  }

  emitOpen() {
    this.readyState = MockWebSocket.OPEN;
    if (this.onopen) {
      this.onopen({});
    }
  }

  emitJson(payload) {
    if (this.onmessage) {
      this.onmessage({ data: JSON.stringify(payload) });
    }
  }
}

describe('B7 frontend chat reconnect & stale submit race regressions', () => {
  let viteServer;
  let RuntimeSession;
  let useRuntimeStore;
  let savedWindow;
  let savedDevConfig;
  let savedFetch;
  let savedWebSocket;
  let activeFetchHandler;

  function defaultFetchHandler(url, init) {
    const pathname = new globalThis.URL(url).pathname;
    if (pathname === '/health') {
      return jsonResponse(200, {
        status: 'ok',
        protocol_version: 'm0-v1',
        llm_mode: 'replay',
        active_provider: 'replay',
        safe_mode: false,
        kill_switch_mode: 'normal',
        active_pack_id: SAMPLE_PACK_ID,
      });
    }
    if (pathname === '/api/v1/packs') {
      return jsonResponse(200, {
        active_pack_id: SAMPLE_PACK_ID,
        packs: [
          {
            id: SAMPLE_PACK_ID,
            source: 'sample',
            is_sample: true,
            is_active: true,
            valid: true,
            validation_error: null,
            manifest: SAMPLE_MANIFEST,
          },
        ],
      });
    }
    if (pathname === '/api/v1/ai/config') {
      return jsonResponse(200, {
        primary_provider: 'antigravity',
        llm_mode: 'replay',
        fallback_enabled: false,
        openai_compat_base_url: '',
        openai_compat_model: '',
        openai_compat_api_key_configured: false,
        agy_timeout_seconds: 40,
        daily_cap: { light: 20, planning: 3, heavy: 0 },
        today_usage: { light_calls: 0, planning_calls: 0, heavy_calls: 0 },
      });
    }
    if (pathname === '/api/v1/today') {
      return jsonResponse(200, { date: '2026-12-09', tasks: [], time_blocks: [], routines: [] });
    }
    if (pathname === '/api/v1/routines') {
      return jsonResponse(200, { routines: [] });
    }
    if (pathname === '/api/v1/system/status') {
      return jsonResponse(200, {
        runtime_health: 'green',
        safe_mode: false,
        kill_switch_mode: 'normal',
        active_provider: 'replay',
        llm_mode: 'replay',
        active_pack_id: SAMPLE_PACK_ID,
        device_id: 'dev_test',
        db_user_version: 1,
        disk_free_bytes: 1024 * 1024 * 1024,
        daily_cap: { light: 20, planning: 3, heavy: 0 },
        today_usage: { light_calls: 0, planning_calls: 0, heavy_calls: 0 },
        last_verified_backup: null,
        issues: [],
      });
    }
    if (pathname === '/api/v1/ops/backups') {
      return jsonResponse(200, {
        retention_policy: { daily_days: 14, monthly_months: 6 },
        backups: [],
      });
    }
    if (pathname === '/api/v1/chat/messages' && (!init?.method || init.method === 'GET')) {
      return jsonResponse(200, {
        character_id: SAMPLE_PACK_ID,
        has_more: false,
        messages: [],
      });
    }
    throw new Error(`Unexpected fetch in test: ${init?.method ?? 'GET'} ${url}`);
  }

  function makePersistedMessage(id, content, hlc) {
    return {
      id,
      character_id: SAMPLE_PACK_ID,
      role: 'assistant',
      content,
      provider: 'replay',
      llm_mode: 'replay',
      input_tokens: 5,
      output_tokens: 4,
      created_at: '2026-12-09T00:00:00Z',
      updated_hlc: hlc,
      device_id: 'dev_test',
      deleted_at: null,
    };
  }

  function sendAuthOkAndSnapshot(sock, connId) {
    sock.emitJson({
      type: 'auth_ok',
      protocol_version: 'm0-v1',
      window: 'workbench',
      connection_id: connId,
      ts: '2026-12-09T00:00:00Z',
    });
    sock.emitJson({
      type: 'state.snapshot',
      avatar_state: 'idle',
      active_pack_id: SAMPLE_PACK_ID,
      runtime_health: 'green',
      kill_switch_mode: 'normal',
      llm_mode: 'replay',
      active_bubble: null,
      safe_mode: false,
      active_provider: 'replay',
      ts: '2026-12-09T00:00:00Z',
    });
  }

  before(async () => {
    savedWindow = globalThis.window;
    savedDevConfig = globalThis.__DAAM_DEV_CONFIG__;
    savedFetch = globalThis.fetch;
    savedWebSocket = globalThis.WebSocket;

    globalThis.window = {
      location: { search: '?window=workbench' },
      setTimeout: (...args) => globalThis.setTimeout(...args),
      clearTimeout: (id) => globalThis.clearTimeout(id),
    };
    globalThis.__DAAM_DEV_CONFIG__ = {
      enabled: true,
      port: 18765,
      authToken: 'a'.repeat(64),
      dataDir: 'L:\\DAAM\\.tmp_run\\b7-regression',
    };
    globalThis.WebSocket = MockWebSocket;
    globalThis.fetch = async (url, init) => activeFetchHandler(String(url), init);

    viteServer = await createServer({
      configFile: false,
      root: DESKTOP_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    const clientModule = await viteServer.ssrLoadModule('/src/transport/client.ts');
    const storeModule = await viteServer.ssrLoadModule('/src/store/runtimeStore.ts');
    RuntimeSession = clientModule.RuntimeSession;
    useRuntimeStore = storeModule.useRuntimeStore;
  });

  after(async () => {
    if (viteServer) {
      await viteServer.close();
    }
    globalThis.window = savedWindow;
    globalThis.__DAAM_DEV_CONFIG__ = savedDevConfig;
    globalThis.fetch = savedFetch;
    globalThis.WebSocket = savedWebSocket;
  });

  async function connectInitialWorkbench(session) {
    MockWebSocket.instances = [];
    activeFetchHandler = defaultFetchHandler;
    await session.start();
    const sock1 = MockWebSocket.instances.at(-1);
    assert.ok(sock1, 'expected initial WebSocket');
    sock1.emitOpen();
    sendAuthOkAndSnapshot(sock1, 'conn-gen1');
    await flushMicrotasks();
    return sock1;
  }

  test('Race #1: reconnect reconcileChat + immediate selectChatPack issues one GET and clears needsReconcile to re-enable send', async () => {
    const session = new RuntimeSession();
    try {
      await connectInitialWorkbench(session);
      session.selectChatPack(SAMPLE_PACK_ID);
      await flushMicrotasks();

      const chatGetDeferred = createDeferred();
      const chatGetUrls = [];
      let turnPostCalls = 0;

      // Put Gen 1 into an active turn (and simulate server close 1001) so reconnect requires reconciliation.
      activeFetchHandler = (url, init) => {
        if (new globalThis.URL(url).pathname === '/api/v1/chat/turns' && init?.method === 'POST') {
          return jsonResponse(202, {
            turn_id: 'turn-gen1-interrupted',
            character_id: SAMPLE_PACK_ID,
            user_message_id: 'user-msg-0',
            assistant_message_id: 'asst-msg-0',
            provider: 'replay',
            llm_mode: 'replay',
          });
        }
        return defaultFetchHandler(url, init);
      };
      const initialTurn = await session.submitChatTurn('interrupted msg', 'auto');
      assert.equal(initialTurn.ok, true);
      assert.equal(useRuntimeStore.getState().chat.activeTurnId, 'turn-gen1-interrupted');

      activeFetchHandler = (url, init) => {
        const pathname = new globalThis.URL(url).pathname;
        if (pathname === '/api/v1/chat/messages') {
          chatGetUrls.push(url);
          return chatGetDeferred.promise;
        }
        if (pathname === '/api/v1/chat/turns' && init?.method === 'POST') {
          turnPostCalls += 1;
          return jsonResponse(202, {
            turn_id: 'turn-after-reconcile',
            character_id: SAMPLE_PACK_ID,
            user_message_id: 'user-msg-1',
            assistant_message_id: 'asst-msg-1',
            provider: 'replay',
            llm_mode: 'replay',
          });
        }
        return defaultFetchHandler(url, init);
      };

      await session.handleRuntimeRestarted('restart');
      const sock2 = MockWebSocket.instances.at(-1);
      assert.ok(sock2);
      sock2.emitOpen();

      // Deliver auth_ok + state.snapshot (which clears pendingReconnectReconcile after starting reconcileChat),
      // then immediately simulate ChatPanel's useEffect calling selectChatPack for the same pack.
      sendAuthOkAndSnapshot(sock2, 'conn-gen2');
      session.selectChatPack(SAMPLE_PACK_ID);
      await flushMicrotasks();

      assert.equal(chatGetUrls.length, 1, 'selectChatPack must not issue a competing second GET');
      assert.equal(useRuntimeStore.getState().chat.needsReconcile, true);

      chatGetDeferred.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: false,
          messages: [makePersistedMessage('m-reconciled', 'recovered history', '100-0001-dev')],
        }),
      );
      await flushMicrotasks(12);

      const chatState = useRuntimeStore.getState().chat;
      assert.equal(chatGetUrls.length, 1);
      assert.equal(chatState.needsReconcile, false);
      assert.equal(chatState.byPack[SAMPLE_PACK_ID]?.messages.length, 1);
      assert.equal(chatState.byPack[SAMPLE_PACK_ID]?.messages[0].id, 'm-reconciled');

      const sendResult = await session.submitChatTurn('hello after reconcile', 'auto');
      assert.equal(sendResult.ok, true);
      assert.equal(turnPostCalls, 1);
    } finally {
      session.dispose();
    }
  });

  test('Race #1b: superseding same-generation replace fetch determines reconcileChat outcome cleanly', async () => {
    const session = new RuntimeSession();
    try {
      await connectInitialWorkbench(session);

      // Subcase A: GET #2 succeeds with fresher history -> reconcileChat clears needsReconcile.
      useRuntimeStore.getState().updateChat((prev) => ({ ...prev, needsReconcile: true }));
      const get1 = createDeferred();
      const get2 = createDeferred();
      const queue = [get1.promise, get2.promise];

      activeFetchHandler = (url, init) => {
        if (new globalThis.URL(url).pathname === '/api/v1/chat/messages') {
          const next = queue.shift();
          assert.ok(next);
          return next;
        }
        return defaultFetchHandler(url, init);
      };

      const reconcilePromise = session.reconcileChat(SAMPLE_PACK_ID);
      const manualFetchPromise = session.fetchChatMessages(SAMPLE_PACK_ID, { mode: 'replace' });

      get1.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: false,
          messages: [makePersistedMessage('m-stale', 'stale', '100-0001-dev')],
        }),
      );
      await flushMicrotasks();

      get2.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: false,
          messages: [makePersistedMessage('m-fresh', 'fresh', '200-0001-dev')],
        }),
      );

      assert.equal(await manualFetchPromise, true);
      assert.equal(await reconcilePromise, true);
      assert.equal(useRuntimeStore.getState().chat.needsReconcile, false);
      assert.deepEqual(
        useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID]?.messages.map((m) => m.id),
        ['m-fresh'],
      );

      // Subcase B: GET #4 supersedes GET #3 and fails (500) -> reconcileChat keeps needsReconcile true.
      useRuntimeStore.getState().updateChat((prev) => ({ ...prev, needsReconcile: true }));
      const get3 = createDeferred();
      const get4 = createDeferred();
      queue.push(get3.promise, get4.promise);

      const reconcileFailPromise = session.reconcileChat(SAMPLE_PACK_ID);
      const manualFailPromise = session.fetchChatMessages(SAMPLE_PACK_ID, { mode: 'replace' });

      get3.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: false,
          messages: [makePersistedMessage('m-ok-but-superseded', 'superseded', '300-0001-dev')],
        }),
      );
      await flushMicrotasks();
      get4.resolve(jsonResponse(500, { detail: 'backend error' }));

      assert.equal(await manualFailPromise, false);
      assert.equal(await reconcileFailPromise, false);
      assert.equal(useRuntimeStore.getState().chat.needsReconcile, true);
    } finally {
      session.dispose();
    }
  });

  test('Race #2: delayed Gen 1 409 JSON body cannot clear Gen 2 submitting lock or mutate Gen 2 chat state', async () => {
    const session = new RuntimeSession();
    try {
      await connectInitialWorkbench(session);

      const delayed409Json = createDeferred();
      const delayedGen2Fetch = createDeferred();
      let postTurnsCount = 0;

      activeFetchHandler = (url, init) => {
        const pathname = new globalThis.URL(url).pathname;
        if (pathname === '/api/v1/chat/turns' && init?.method === 'POST') {
          postTurnsCount += 1;
          if (postTurnsCount === 1) {
            return {
              ok: false,
              status: 409,
              json: () => delayed409Json.promise,
            };
          }
          if (postTurnsCount === 2) {
            return delayedGen2Fetch.promise;
          }
          throw new Error(`Duplicate POST /chat/turns must be blocked; count=${postTurnsCount}`);
        }
        return defaultFetchHandler(url, init);
      };

      // Start Gen 1 submit and wait until it receives 409 and awaits response.json().
      const oldSubmitPromise = session.submitChatTurn('gen1 busy msg', 'auto');
      await flushMicrotasks();
      assert.equal(postTurnsCount, 1);

      // Reconnect cleanly into Gen 2 while Gen 1's 409 .json() is still pending.
      await session.handleRuntimeRestarted('restart');
      const sock2 = MockWebSocket.instances.at(-1);
      assert.ok(sock2);
      sock2.emitOpen();
      sendAuthOkAndSnapshot(sock2, 'conn-gen2');
      await flushMicrotasks(12);
      assert.equal(useRuntimeStore.getState().chat.needsReconcile, false);
      assert.equal(useRuntimeStore.getState().chat.submitting, false);

      // Start Gen 2 submit (paused in flight on delayedGen2Fetch).
      const newSubmitPromise = session.submitChatTurn('gen2 live msg', 'auto');
      await flushMicrotasks();
      assert.equal(postTurnsCount, 2);
      assert.equal(useRuntimeStore.getState().chat.submitting, true);

      // Release Gen 1's 409 JSON body during active Gen 2 submission.
      delayed409Json.resolve({ detail: 'A chat turn is already active' });
      const oldResult = await oldSubmitPromise;
      assert.equal(oldResult.ok, false);

      // Gen 2 submission lock, needsReconcile, and submitError must be completely untouched.
      const midState = useRuntimeStore.getState().chat;
      assert.equal(midState.submitting, true);
      assert.equal(midState.needsReconcile, false);
      assert.equal(midState.submitError, null);

      // Verify double-submit lock still blocks another Gen 2 send without calling fetch.
      const dupResult = await session.submitChatTurn('duplicate gen2', 'auto');
      assert.equal(dupResult.ok, false);
      assert.equal(postTurnsCount, 2);

      // Complete Gen 2 submission cleanly.
      delayedGen2Fetch.resolve(
        jsonResponse(202, {
          turn_id: 'turn-gen2',
          character_id: SAMPLE_PACK_ID,
          user_message_id: 'u-gen2',
          assistant_message_id: 'a-gen2',
          provider: 'replay',
          llm_mode: 'replay',
        }),
      );
      const newResult = await newSubmitPromise;
      assert.equal(newResult.ok, true);
      assert.equal(useRuntimeStore.getState().chat.submitting, false);
      assert.equal(useRuntimeStore.getState().chat.activeTurnId, 'turn-gen2');
      assert.equal(useRuntimeStore.getState().chat.needsReconcile, false);
    } finally {
      session.dispose();
    }
  });

  test('Race #2b: delayed 422 / 500 submitChatTurn and 500 cancelChatTurn bodies cannot mutate newer generation', async () => {
    const session = new RuntimeSession();
    try {
      for (const status of [422, 500]) {
        await connectInitialWorkbench(session);
        const delayedBody = createDeferred();
        activeFetchHandler = (url, init) => {
          if (
            new globalThis.URL(url).pathname === '/api/v1/chat/turns' &&
            init?.method === 'POST'
          ) {
            return {
              ok: false,
              status,
              json: () => delayedBody.promise,
            };
          }
          return defaultFetchHandler(url, init);
        };

        const oldSubmit = session.submitChatTurn(`gen1 ${status}`, 'auto');
        await flushMicrotasks();

        await session.handleRuntimeRestarted('safe_mode');
        const sockNext = MockWebSocket.instances.at(-1);
        assert.ok(sockNext);
        sockNext.emitOpen();
        sendAuthOkAndSnapshot(sockNext, `conn-${status}`);
        await flushMicrotasks(12);

        delayedBody.resolve({ detail: `stale ${status} detail` });
        const result = await oldSubmit;
        assert.equal(result.ok, false);
        assert.equal(useRuntimeStore.getState().chat.submitError, null);
        assert.equal(useRuntimeStore.getState().chat.needsReconcile, false);
        assert.equal(useRuntimeStore.getState().chat.submitting, false);
      }

      // Cancel 500 delayed body across generation change must not overwrite new cancelNotice.
      await connectInitialWorkbench(session);
      const delayedCancelBody = createDeferred();
      activeFetchHandler = (url, init) => {
        if (new globalThis.URL(url).pathname.endsWith('/cancel') && init?.method === 'POST') {
          return {
            ok: false,
            status: 500,
            json: () => delayedCancelBody.promise,
          };
        }
        return defaultFetchHandler(url, init);
      };

      const oldCancel = session.cancelChatTurn('turn-stale');
      await flushMicrotasks();

      await session.handleRuntimeRestarted('restart');
      const sockAfterCancel = MockWebSocket.instances.at(-1);
      assert.ok(sockAfterCancel);
      sockAfterCancel.emitOpen();
      sendAuthOkAndSnapshot(sockAfterCancel, 'conn-after-cancel');
      await flushMicrotasks(12);

      delayedCancelBody.resolve({ detail: 'stale cancel error' });
      await oldCancel;
      assert.equal(useRuntimeStore.getState().chat.cancelNotice, null);
    } finally {
      session.dispose();
    }
  });

  test('Race #3a: older prepend returning before reconcileChat latest replace keeps needsReconcile true until latest applies', async () => {
    const session = new RuntimeSession();
    try {
      await connectInitialWorkbench(session);

      const olderMsg = makePersistedMessage('m-older', 'older page', '100-0001-dev');
      const cachedMsg = makePersistedMessage('m-cached', 'cached page', '200-0001-dev');
      const latestMsg = makePersistedMessage('m-latest', 'latest page', '300-0001-dev');

      // Seed Gen 1 cache with has_more: true and enter an interrupted turn before reconnecting.
      activeFetchHandler = (url, init) => {
        const pathname = new globalThis.URL(url).pathname;
        if (pathname === '/api/v1/chat/messages') {
          return jsonResponse(200, {
            character_id: SAMPLE_PACK_ID,
            has_more: true,
            messages: [cachedMsg],
          });
        }
        if (pathname === '/api/v1/chat/turns' && init?.method === 'POST') {
          return jsonResponse(202, {
            turn_id: 'turn-gen1-interrupted',
            character_id: SAMPLE_PACK_ID,
            user_message_id: 'u-gen1',
            assistant_message_id: 'a-gen1',
            provider: 'replay',
            llm_mode: 'replay',
          });
        }
        return defaultFetchHandler(url, init);
      };

      assert.equal(await session.fetchChatMessages(SAMPLE_PACK_ID, { mode: 'replace' }), true);
      assert.equal(useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID]?.hasMore, true);
      assert.equal((await session.submitChatTurn('interrupted turn', 'auto')).ok, true);

      const latestDeferred = createDeferred();
      const olderDeferred = createDeferred();
      const latestUrls = [];
      const olderUrls = [];
      let postTurnsCount = 0;

      activeFetchHandler = (url, init) => {
        const parsed = new globalThis.URL(url);
        if (parsed.pathname === '/api/v1/chat/messages') {
          if (parsed.searchParams.get('before_hlc')) {
            olderUrls.push(url);
            return olderDeferred.promise;
          }
          latestUrls.push(url);
          return latestDeferred.promise;
        }
        if (parsed.pathname === '/api/v1/chat/turns' && init?.method === 'POST') {
          postTurnsCount += 1;
          return jsonResponse(202, {
            turn_id: 'turn-gen2-after-both',
            character_id: SAMPLE_PACK_ID,
            user_message_id: 'u-gen2',
            assistant_message_id: 'a-gen2',
            provider: 'replay',
            llm_mode: 'replay',
          });
        }
        return defaultFetchHandler(url, init);
      };

      await session.handleRuntimeRestarted('restart');
      const sock2 = MockWebSocket.instances.at(-1);
      assert.ok(sock2);
      sock2.emitOpen();
      sendAuthOkAndSnapshot(sock2, 'conn-gen2');
      await flushMicrotasks();

      assert.equal(latestUrls.length, 1);
      assert.equal(olderUrls.length, 0);

      // User triggers "加载更早消息" while reconcileChat latest-page fetch is still pending.
      const oldestCached = useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID]?.messages[0];
      assert.equal(oldestCached?.id, 'm-cached');
      const prependPromise = session.fetchChatMessages(SAMPLE_PACK_ID, {
        beforeHlc: oldestCached.updated_hlc,
        mode: 'prepend',
      });
      await flushMicrotasks();
      assert.equal(olderUrls.length, 1);
      assert.equal(latestUrls.length, 1);

      // 1) Older page completes FIRST -> must NOT clear needsReconcile or unlock submitChatTurn.
      olderDeferred.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: false,
          messages: [olderMsg],
        }),
      );
      assert.equal(await prependPromise, true);
      await flushMicrotasks(12);

      assert.equal(useRuntimeStore.getState().chat.needsReconcile, true);
      assert.deepEqual(
        useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID]?.messages.map((m) => m.id),
        ['m-older', 'm-cached'],
      );
      const blocked = await session.submitChatTurn('must remain blocked', 'auto');
      assert.equal(blocked.ok, false);
      assert.equal(postTurnsCount, 0);

      // 2) Latest page completes SECOND -> must apply latest, clear needsReconcile, and allow send.
      latestDeferred.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: true,
          messages: [cachedMsg, latestMsg],
        }),
      );
      await flushMicrotasks(12);

      assert.equal(useRuntimeStore.getState().chat.needsReconcile, false);
      assert.deepEqual(
        useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID]?.messages.map((m) => m.id),
        ['m-cached', 'm-latest'],
      );
      const allowed = await session.submitChatTurn('send after latest applied', 'auto');
      assert.equal(allowed.ok, true);
      assert.equal(postTurnsCount, 1);
    } finally {
      session.dispose();
    }
  });

  test('Race #3b: reconcileChat latest replace returning before older prepend preserves latest and keeps send unlocked', async () => {
    const session = new RuntimeSession();
    try {
      await connectInitialWorkbench(session);

      const olderMsg = makePersistedMessage('m-older', 'older page', '100-0001-dev');
      const cachedMsg = makePersistedMessage('m-cached', 'cached page', '200-0001-dev');
      const latestMsg = makePersistedMessage('m-latest', 'latest page', '300-0001-dev');

      activeFetchHandler = (url, init) => {
        const pathname = new globalThis.URL(url).pathname;
        if (pathname === '/api/v1/chat/messages') {
          return jsonResponse(200, {
            character_id: SAMPLE_PACK_ID,
            has_more: true,
            messages: [cachedMsg],
          });
        }
        if (pathname === '/api/v1/chat/turns' && init?.method === 'POST') {
          return jsonResponse(202, {
            turn_id: 'turn-gen1-interrupted',
            character_id: SAMPLE_PACK_ID,
            user_message_id: 'u-gen1',
            assistant_message_id: 'a-gen1',
            provider: 'replay',
            llm_mode: 'replay',
          });
        }
        return defaultFetchHandler(url, init);
      };

      assert.equal(await session.fetchChatMessages(SAMPLE_PACK_ID, { mode: 'replace' }), true);
      assert.equal((await session.submitChatTurn('interrupted turn', 'auto')).ok, true);

      const latestDeferred = createDeferred();
      const olderDeferred = createDeferred();
      let latestIssued = 0;
      let olderIssued = 0;
      let postTurnsCount = 0;

      activeFetchHandler = (url, init) => {
        const parsed = new globalThis.URL(url);
        if (parsed.pathname === '/api/v1/chat/messages') {
          if (parsed.searchParams.get('before_hlc')) {
            olderIssued += 1;
            return olderDeferred.promise;
          }
          latestIssued += 1;
          if (latestIssued === 1) {
            return latestDeferred.promise;
          }
          return jsonResponse(200, {
            character_id: SAMPLE_PACK_ID,
            has_more: false,
            messages: [olderMsg, cachedMsg, latestMsg],
          });
        }
        if (parsed.pathname === '/api/v1/chat/turns' && init?.method === 'POST') {
          postTurnsCount += 1;
          return jsonResponse(202, {
            turn_id: `turn-gen2-${postTurnsCount}`,
            character_id: SAMPLE_PACK_ID,
            user_message_id: `u-gen2-${postTurnsCount}`,
            assistant_message_id: `a-gen2-${postTurnsCount}`,
            provider: 'replay',
            llm_mode: 'replay',
          });
        }
        return defaultFetchHandler(url, init);
      };

      await session.handleRuntimeRestarted('restart');
      const sock2 = MockWebSocket.instances.at(-1);
      assert.ok(sock2);
      sock2.emitOpen();
      sendAuthOkAndSnapshot(sock2, 'conn-gen2');
      await flushMicrotasks();

      const prependPromise = session.fetchChatMessages(SAMPLE_PACK_ID, {
        beforeHlc: cachedMsg.updated_hlc,
        mode: 'prepend',
      });
      await flushMicrotasks();
      assert.equal(latestIssued, 1);
      assert.equal(olderIssued, 1);

      // 1) Latest page completes FIRST while prepend is still pending -> latest is visible & send works.
      latestDeferred.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: true,
          messages: [cachedMsg, latestMsg],
        }),
      );
      await flushMicrotasks(12);

      assert.equal(useRuntimeStore.getState().chat.needsReconcile, false);
      assert.deepEqual(
        useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID]?.messages.map((m) => m.id),
        ['m-cached', 'm-latest'],
      );
      const sendWhilePrependPending = await session.submitChatTurn(
        'send while prepend still pending',
        'auto',
      );
      assert.equal(sendWhilePrependPending.ok, true);
      assert.equal(postTurnsCount, 1);

      // 2) Older page completes SECOND -> latest remains present alongside older, send stays unlocked.
      olderDeferred.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: false,
          messages: [olderMsg],
        }),
      );
      assert.equal(await prependPromise, true);
      await flushMicrotasks(12);

      assert.equal(useRuntimeStore.getState().chat.needsReconcile, false);
      assert.deepEqual(
        useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID]?.messages.map((m) => m.id),
        ['m-older', 'm-cached', 'm-latest'],
      );

      // Complete turn-gen2-1 so activeTurnId clears, then confirm another send succeeds cleanly.
      sock2.emitJson({
        type: 'chat.done',
        turn_id: 'turn-gen2-1',
        message_id: 'a-gen2-1',
        status: 'completed',
        full_text: 'reply 1',
        provider: 'replay',
        fallback_reason: null,
        usage: null,
        ts: '2026-12-09T00:00:10Z',
      });
      await flushMicrotasks(12);

      const sendAfterPrependDone = await session.submitChatTurn(
        'send after prepend completed',
        'auto',
      );
      assert.equal(sendAfterPrependDone.ok, true);
      assert.equal(postTurnsCount, 2);
    } finally {
      session.dispose();
    }
  });

  test('Race #4: boundary shift invalidates stale before_hlc prepend so m-01 is never skipped and normal pagination retrieves m-01..m-00', async () => {
    const session = new RuntimeSession();
    try {
      await connectInitialWorkbench(session);

      const allMsgs = Array.from({ length: 42 }, (_, idx) =>
        makePersistedMessage(
          `m-${String(idx).padStart(2, '0')}`,
          `message ${idx}`,
          `${String(1000 + idx).padStart(4, '0')}-0001-dev`,
        ),
      );
      const cachedPage = allMsgs.slice(1, 41); // m-01..m-40
      const gen2LatestPage = allMsgs.slice(2, 42); // m-02..m-41

      activeFetchHandler = (url, init) => {
        const parsed = new globalThis.URL(url);
        if (parsed.pathname === '/api/v1/chat/messages') {
          assert.equal(parsed.searchParams.get('limit'), '40');
          return jsonResponse(200, {
            character_id: SAMPLE_PACK_ID,
            has_more: true,
            messages: cachedPage,
          });
        }
        return defaultFetchHandler(url, init);
      };

      assert.equal(await session.fetchChatMessages(SAMPLE_PACK_ID, { mode: 'replace' }), true);
      const bucketGen1 = useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID];
      assert.equal(bucketGen1?.messages.length, 40);
      assert.equal(bucketGen1?.messages[0].id, 'm-01');
      assert.equal(bucketGen1?.messages[39].id, 'm-40');
      assert.equal(bucketGen1?.hasMore, true);

      const latestDeferred = createDeferred();
      const stalePrependDeferred = createDeferred();
      let latestReqCount = 0;
      let stalePrependReqCount = 0;

      activeFetchHandler = (url, init) => {
        const parsed = new globalThis.URL(url);
        if (parsed.pathname === '/api/v1/chat/messages') {
          assert.equal(parsed.searchParams.get('limit'), '40');
          const beforeHlc = parsed.searchParams.get('before_hlc');
          if (beforeHlc) {
            if (beforeHlc === allMsgs[1].updated_hlc) {
              stalePrependReqCount += 1;
              return stalePrependDeferred.promise;
            }
            const older = allMsgs.filter((msg) => msg.updated_hlc < beforeHlc);
            const slice = older.slice(-40);
            return jsonResponse(200, {
              character_id: SAMPLE_PACK_ID,
              has_more: older.length > slice.length,
              messages: slice,
            });
          }
          latestReqCount += 1;
          return latestDeferred.promise;
        }
        return defaultFetchHandler(url, init);
      };

      await session.handleRuntimeRestarted('restart');
      const sock2 = MockWebSocket.instances.at(-1);
      assert.ok(sock2);
      sock2.emitOpen();
      sendAuthOkAndSnapshot(sock2, 'conn-gen2');
      await flushMicrotasks();
      assert.equal(latestReqCount, 1);

      // Concurrently trigger "加载更早消息" using stale oldest cursor m-01 before m-02..m-41 arrives.
      const stalePrependPromise = session.fetchChatMessages(SAMPLE_PACK_ID, {
        beforeHlc: allMsgs[1].updated_hlc,
        mode: 'prepend',
      });
      await flushMicrotasks();
      assert.equal(stalePrependReqCount, 1);

      // 1) Latest page completes FIRST -> shifts window to m-02..m-41, hasMore remains true.
      latestDeferred.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: true,
          messages: gen2LatestPage,
        }),
      );
      await flushMicrotasks(12);

      const midBucket = useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID];
      assert.equal(midBucket?.messages.length, 40);
      assert.equal(midBucket?.messages[0].id, 'm-02');
      assert.equal(midBucket?.messages[39].id, 'm-41');
      assert.equal(midBucket?.hasMore, true);

      // 2) Late stale prepend ([m-00], has_more=false) resolves SECOND -> must be ignored cleanly.
      stalePrependDeferred.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: false,
          messages: [allMsgs[0]],
        }),
      );
      assert.equal(await stalePrependPromise, false);
      await flushMicrotasks(12);

      const afterStaleBucket = useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID];
      assert.equal(afterStaleBucket?.messages.length, 40);
      assert.equal(afterStaleBucket?.messages[0].id, 'm-02');
      assert.equal(afterStaleBucket?.messages[39].id, 'm-41');
      assert.equal(afterStaleBucket?.hasMore, true);
      assert.equal(afterStaleBucket?.loadingOlder, false);

      // 3) Normal pagination from current oldest (m-02) retrieves m-01 and m-00 without skipping m-01.
      const retryPrependOk = await session.fetchChatMessages(SAMPLE_PACK_ID, {
        beforeHlc: afterStaleBucket.messages[0].updated_hlc,
        mode: 'prepend',
      });
      assert.equal(retryPrependOk, true);
      await flushMicrotasks(12);

      const finalBucket = useRuntimeStore.getState().chat.byPack[SAMPLE_PACK_ID];
      assert.deepEqual(
        finalBucket?.messages.map((msg) => msg.id),
        allMsgs.map((msg) => msg.id),
      );
      assert.equal(finalBucket?.messages[41].id, 'm-41');
      assert.equal(finalBucket?.hasMore, false);
      assert.equal(finalBucket?.loadingOlder, false);
    } finally {
      session.dispose();
    }
  });

  test('Race #5: reconnect auto-reconcileChat preserves newly accepted Gen 2 turn and blocks duplicate POST until chat.done', async () => {
    const session = new RuntimeSession();
    try {
      await connectInitialWorkbench(session);

      const cachedMsg = makePersistedMessage('m-cached', 'cached msg', '100-0001-dev');
      const reconciledMsg = makePersistedMessage('m-reconciled', 'reconciled msg', '200-0001-dev');
      const liveUserMsg = makePersistedMessage('u-gen2-live', 'hello on gen2', '300-0001-dev');
      liveUserMsg.role = 'user';
      const liveAssistantMsg = makePersistedMessage(
        'a-gen2-live',
        'final gen2 reply',
        '400-0001-dev',
      );

      activeFetchHandler = (url, init) => {
        if (new globalThis.URL(url).pathname === '/api/v1/chat/messages') {
          return jsonResponse(200, {
            character_id: SAMPLE_PACK_ID,
            has_more: false,
            messages: [cachedMsg],
          });
        }
        return defaultFetchHandler(url, init);
      };

      assert.equal(await session.fetchChatMessages(SAMPLE_PACK_ID, { mode: 'replace' }), true);
      const gen1Chat = useRuntimeStore.getState().chat;
      assert.equal(gen1Chat.activeTurnId, null);
      assert.equal(gen1Chat.submitting, false);
      assert.equal(gen1Chat.needsReconcile, false);

      const reconcileGetDeferred = createDeferred();
      let getMessagesCount = 0;
      let postTurnsCount = 0;

      activeFetchHandler = (url, init) => {
        const pathname = new globalThis.URL(url).pathname;
        if (pathname === '/api/v1/chat/messages') {
          getMessagesCount += 1;
          if (getMessagesCount === 1) {
            return reconcileGetDeferred.promise;
          }
          return jsonResponse(200, {
            character_id: SAMPLE_PACK_ID,
            has_more: false,
            messages: [cachedMsg, reconciledMsg, liveUserMsg, liveAssistantMsg],
          });
        }
        if (pathname === '/api/v1/chat/turns' && init?.method === 'POST') {
          postTurnsCount += 1;
          if (postTurnsCount === 1) {
            return jsonResponse(202, {
              turn_id: 'turn-gen2-live',
              character_id: SAMPLE_PACK_ID,
              user_message_id: 'u-gen2-live',
              assistant_message_id: 'a-gen2-live',
              provider: 'replay',
              llm_mode: 'replay',
            });
          }
          return jsonResponse(202, {
            turn_id: 'turn-gen2-after-done',
            character_id: SAMPLE_PACK_ID,
            user_message_id: 'u-gen2-after-done',
            assistant_message_id: 'a-gen2-after-done',
            provider: 'replay',
            llm_mode: 'replay',
          });
        }
        return defaultFetchHandler(url, init);
      };

      await session.handleRuntimeRestarted('restart');
      const sock2 = MockWebSocket.instances.at(-1);
      assert.ok(sock2);
      sock2.emitOpen();
      sendAuthOkAndSnapshot(sock2, 'conn-gen2');
      await flushMicrotasks();

      assert.equal(getMessagesCount, 1);
      assert.equal(useRuntimeStore.getState().chat.needsReconcile, false);

      // Submit a new turn on Gen 2 while auto-reconcile GET is still pending.
      const submitLive = await session.submitChatTurn('hello on gen2', 'auto');
      assert.equal(submitLive.ok, true);
      assert.equal(postTurnsCount, 1);
      assert.equal(useRuntimeStore.getState().chat.activeTurnId, 'turn-gen2-live');
      assert.equal(
        useRuntimeStore.getState().chat.boundTurns['turn-gen2-live']?.status,
        'streaming',
      );

      // Release auto-reconcile history WITHOUT turn-gen2-live's reply yet.
      reconcileGetDeferred.resolve(
        jsonResponse(200, {
          character_id: SAMPLE_PACK_ID,
          has_more: false,
          messages: [cachedMsg, reconciledMsg],
        }),
      );
      await flushMicrotasks(16);

      const postReconcileChat = useRuntimeStore.getState().chat;
      assert.deepEqual(
        postReconcileChat.byPack[SAMPLE_PACK_ID]?.messages.map((msg) => msg.id),
        ['m-cached', 'm-reconciled'],
      );
      assert.equal(postReconcileChat.activeTurnId, 'turn-gen2-live');
      assert.equal(postReconcileChat.boundTurns['turn-gen2-live']?.status, 'streaming');
      assert.equal(postReconcileChat.boundTurns['turn-gen2-live']?.cancelling, false);
      assert.equal(postReconcileChat.needsReconcile, false);

      // Client must still block duplicate submits while turn-gen2-live is active.
      const dupBlocked = await session.submitChatTurn('must be blocked while active', 'auto');
      assert.equal(dupBlocked.ok, false);
      assert.equal(postTurnsCount, 1);

      // Stream completion clears activeTurnId cleanly and unlocks the next submit.
      sock2.emitJson({
        type: 'chat.delta',
        turn_id: 'turn-gen2-live',
        seq: 0,
        delta: 'final gen2 ',
        provider: 'replay',
        ts: '2026-12-09T00:00:05Z',
      });
      assert.equal(
        useRuntimeStore.getState().chat.boundTurns['turn-gen2-live']?.assembledText,
        'final gen2 ',
      );

      sock2.emitJson({
        type: 'chat.done',
        turn_id: 'turn-gen2-live',
        message_id: 'a-gen2-live',
        status: 'completed',
        full_text: 'final gen2 reply',
        provider: 'replay',
        fallback_reason: null,
        usage: null,
        ts: '2026-12-09T00:00:06Z',
      });
      await flushMicrotasks(16);

      assert.equal(useRuntimeStore.getState().chat.activeTurnId, null);
      const submitAfterDone = await session.submitChatTurn('send after done', 'auto');
      assert.equal(submitAfterDone.ok, true);
      assert.equal(postTurnsCount, 2);
    } finally {
      session.dispose();
    }
  });
});
