import { useEffect, useRef, useState, type FormEvent } from 'react';
import { describeAiReason } from '../chat/chatState';
import { useRuntimeStore } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';
import type { AiConfigUpdateRequest } from '../types/protocol';

function validateFallbackUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > 512) {
    return '备用接口地址长度不能超过 512 个字符。';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '备用接口地址必须以 http:// 或 https:// 开头。';
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return '备用接口地址不能包含内嵌凭据、查询参数或锚点片段。';
    }
  } catch {
    return '备用接口地址格式无效。';
  }
  return null;
}

export function AiSettingsPanel() {
  const phase = useRuntimeStore((s) => s.phase);
  const connectionId = useRuntimeStore((s) => s.connectionId);
  const health = useRuntimeStore((s) => s.health);
  const snapshot = useRuntimeStore((s) => s.snapshot);
  const aiConfig = useRuntimeStore((s) => s.aiConfig);
  const aiConfigLoading = useRuntimeStore((s) => s.aiConfigLoading);
  const aiConfigSaving = useRuntimeStore((s) => s.aiConfigSaving);
  const aiConfigError = useRuntimeStore((s) => s.aiConfigError);
  const fallbackProbeLoading = useRuntimeStore((s) => s.fallbackProbeLoading);
  const fallbackProbeResult = useRuntimeStore((s) => s.fallbackProbeResult);

  const [fallbackEnabled, setFallbackEnabled] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [timeoutSeconds, setTimeoutSeconds] = useState('40');
  const [draftApiKey, setDraftApiKey] = useState('');
  const [dirty, setDirty] = useState(false);
  const [formValidationError, setFormValidationError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const autoFetchedConnRef = useRef<string | null>(null);

  useEffect(() => {
    if (phase !== 'connected') {
      return;
    }
    if (
      !aiConfig &&
      !aiConfigLoading &&
      !aiConfigError &&
      autoFetchedConnRef.current !== connectionId
    ) {
      autoFetchedConnRef.current = connectionId;
      void runtimeSession.fetchAiConfig();
    }
  }, [phase, connectionId, aiConfig, aiConfigLoading, aiConfigError]);

  useEffect(() => {
    if (!aiConfig || dirty) {
      return;
    }
    setFallbackEnabled(aiConfig.fallback_enabled);
    setBaseUrl(aiConfig.openai_compat_base_url);
    setModel(aiConfig.openai_compat_model);
    setTimeoutSeconds(String(aiConfig.agy_timeout_seconds));
  }, [aiConfig, dirty]);

  useEffect(() => {
    return () => {
      setDraftApiKey('');
    };
  }, []);

  const llmMode = aiConfig?.llm_mode ?? snapshot?.llm_mode ?? health?.llm_mode ?? '-';
  const actualProvider = snapshot?.active_provider ?? health?.active_provider ?? '-';
  const safeMode = snapshot?.safe_mode ?? health?.safe_mode ?? false;
  const killSwitchMode = snapshot?.kill_switch_mode ?? health?.kill_switch_mode ?? 'normal';

  const handleRefresh = () => {
    setDirty(false);
    setSaveNotice(null);
    setFormValidationError(null);
    void runtimeSession.fetchAiConfig();
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormValidationError(null);
    setSaveNotice(null);

    const urlError = validateFallbackUrl(baseUrl);
    if (urlError) {
      setFormValidationError(urlError);
      return;
    }

    const parsedTimeout = Number(timeoutSeconds.trim());
    if (!Number.isInteger(parsedTimeout) || parsedTimeout < 5 || parsedTimeout > 120) {
      setFormValidationError('主通道超时时间必须是 5 到 120 之间的整数（秒）。');
      return;
    }

    const trimmedModel = model.trim();
    if (trimmedModel.length > 128) {
      setFormValidationError('模型名称长度不能超过 128 个字符。');
      return;
    }

    const payload: AiConfigUpdateRequest = {
      fallback_enabled: fallbackEnabled,
      openai_compat_base_url: baseUrl.trim(),
      openai_compat_model: trimmedModel,
      agy_timeout_seconds: parsedTimeout,
    };
    if (draftApiKey.length > 0) {
      payload.openai_compat_api_key = draftApiKey;
    }

    const result = await runtimeSession.updateAiConfig(payload);
    if (result.ok) {
      setDraftApiKey('');
      setDirty(false);
      setSaveNotice(
        draftApiKey.length > 0
          ? '配置与新密钥已保存（密钥已加密存入本机密钥环，内存中草稿已清空）。'
          : '配置已保存（未修改现有密钥）。',
      );
    }
  };

  const handleDeleteKey = async () => {
    setFormValidationError(null);
    setSaveNotice(null);
    const result = await runtimeSession.updateAiConfig({ openai_compat_api_key: null });
    if (result.ok) {
      setDraftApiKey('');
      setSaveNotice('已从密钥环删除备用通道 API 密钥。');
    }
  };

  const handleTestFallback = () => {
    setSaveNotice(null);
    void runtimeSession.testAiFallback();
  };

  return (
    <div data-testid="ai-settings-panel" className="space-y-4">
      <section className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-100">运行模式与当日用量（只读）</h2>
            <p className="text-[11px] text-slate-400">
              模式与配额上限由启动环境控制；本页不自动探测外部通道。
            </p>
          </div>
          <button
            type="button"
            data-testid="ai-refresh-button"
            disabled={phase !== 'connected' || aiConfigLoading}
            onClick={handleRefresh}
            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {aiConfigLoading ? '刷新中…' : '刷新配置与用量'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
            <div className="text-[11px] text-slate-400">运行模式 (DAAM_LLM_MODE)</div>
            <div data-testid="ai-llm-mode" className="mt-1 font-mono font-semibold text-sky-300">
              {llmMode}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
            <div className="text-[11px] text-slate-400">主通道 / 当前实际提供方</div>
            <div data-testid="ai-provider-summary" className="mt-1 font-mono text-slate-100">
              {aiConfig?.primary_provider ?? 'antigravity'} → {actualProvider}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
            <div className="text-[11px] text-slate-400">安全模式 / 物理总闸</div>
            <div data-testid="ai-safety-summary" className="mt-1 text-slate-100">
              安全模式：{safeMode ? '开启' : '关闭'} · 总闸：{killSwitchMode}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
            <div className="text-[11px] text-slate-400">
              今日 Token（{aiConfig?.today_usage.usage_date ?? '-'}）
            </div>
            <div data-testid="ai-token-summary" className="mt-1 font-mono text-slate-100">
              in={aiConfig?.today_usage.input_tokens ?? 0} · out=
              {aiConfig?.today_usage.output_tokens ?? 0}
            </div>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 px-3 py-2 text-xs">
            <div className="text-[11px] text-slate-400">轻调用 (light)</div>
            <div data-testid="ai-cap-light" className="mt-0.5 font-mono text-slate-100">
              {aiConfig?.today_usage.light_calls ?? 0} / {aiConfig?.daily_cap.light ?? '-'}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 px-3 py-2 text-xs">
            <div className="text-[11px] text-slate-400">排程规划 (planning)</div>
            <div data-testid="ai-cap-planning" className="mt-0.5 font-mono text-slate-100">
              {aiConfig?.today_usage.planning_calls ?? 0} / {aiConfig?.daily_cap.planning ?? '-'}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 px-3 py-2 text-xs">
            <div className="text-[11px] text-slate-400">重模型 (heavy)</div>
            <div data-testid="ai-cap-heavy" className="mt-0.5 font-mono text-slate-100">
              {aiConfig?.today_usage.heavy_calls ?? 0} / {aiConfig?.daily_cap.heavy ?? '-'}
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-100">
              主通道超时与 OpenAI 兼容备用配置
            </h2>
            <p className="text-[11px] text-slate-400">
              API 密钥仅写入本机密钥环，从不回显至前端或日志；留空密码框保存将保留既有密钥。
            </p>
          </div>
          <span
            data-testid="ai-key-status"
            className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
              aiConfig?.openai_compat_api_key_configured
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                : 'border-slate-700 bg-slate-800 text-slate-300'
            }`}
          >
            密钥状态：{aiConfig?.openai_compat_api_key_configured ? '已配置' : '未配置'}
          </span>
        </div>

        {(formValidationError || aiConfigError || saveNotice) && (
          <div
            data-testid="ai-config-feedback"
            className={`mb-3 rounded-lg border px-3 py-2 text-xs ${
              formValidationError || aiConfigError
                ? 'border-rose-500/50 bg-rose-500/10 text-rose-200'
                : 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
            }`}
          >
            {formValidationError ?? aiConfigError ?? saveNotice}
          </div>
        )}

        <form onSubmit={(e) => void handleSave(e)} className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
            <label className="flex cursor-pointer items-center gap-2 text-slate-200">
              <input
                type="checkbox"
                data-testid="ai-fallback-enabled"
                checked={fallbackEnabled}
                onChange={(event) => {
                  setFallbackEnabled(event.target.checked);
                  setDirty(true);
                }}
                className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900"
              />
              <span>启用 OpenAI 兼容备用降级通道</span>
            </label>

            <label className="flex items-center gap-2 text-slate-300">
              <span>Antigravity 超时（5–120 秒）</span>
              <input
                type="number"
                data-testid="ai-timeout-input"
                min={5}
                max={120}
                step={1}
                value={timeoutSeconds}
                onChange={(event) => {
                  setTimeoutSeconds(event.target.value);
                  setDirty(true);
                }}
                className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-slate-100"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">备用接口 Base URL</span>
              <input
                type="text"
                data-testid="ai-base-url-input"
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  setDirty(true);
                }}
                placeholder="https://api.example.com/v1"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">备用模型名称</span>
              <input
                type="text"
                data-testid="ai-model-input"
                value={model}
                onChange={(event) => {
                  setModel(event.target.value);
                  setDirty(true);
                }}
                placeholder="例如 gpt-4o-mini"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">
              替换 API 密钥（仅内存暂存；留空则保持原有密钥不变）
            </span>
            <input
              type="password"
              data-testid="ai-api-key-input"
              autoComplete="off"
              value={draftApiKey}
              onChange={(event) => setDraftApiKey(event.target.value)}
              placeholder={
                aiConfig?.openai_compat_api_key_configured
                  ? '已存储密钥（如需替换请重新输入）'
                  : '输入新的 API 密钥'
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="submit"
              data-testid="ai-save-config-button"
              disabled={phase !== 'connected' || aiConfigSaving}
              className="rounded-lg border border-sky-500/60 bg-sky-500/20 px-3.5 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {aiConfigSaving ? '保存中…' : '保存配置'}
            </button>

            <button
              type="button"
              data-testid="ai-delete-key-button"
              disabled={
                phase !== 'connected' ||
                aiConfigSaving ||
                !aiConfig?.openai_compat_api_key_configured
              }
              onClick={() => void handleDeleteKey()}
              className="rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-45"
            >
              删除密钥
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-100">手动备用通道连通性探测</h2>
            <p className="text-[11px] text-slate-400">
              仅在手动点击后发送一次短句探测；live 模式下消耗 1 次轻调用额度，遇 401/403/429
              立即停止不重试。
            </p>
          </div>
          <button
            type="button"
            data-testid="ai-test-fallback-button"
            disabled={phase !== 'connected' || fallbackProbeLoading}
            onClick={handleTestFallback}
            className="rounded-lg border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {fallbackProbeLoading ? '探测中…' : '测试备用通道'}
          </button>
        </div>

        {fallbackProbeResult && (
          <div
            data-testid="ai-test-fallback-result"
            className={`mt-3 rounded-lg border p-3 text-xs ${
              fallbackProbeResult.ok
                ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-100'
                : 'border-amber-500/50 bg-amber-500/10 text-amber-100'
            }`}
          >
            <div className="font-semibold">
              {fallbackProbeResult.ok ? '备用通道探测成功' : '备用通道未联通或被策略拦截'} · 耗时{' '}
              {fallbackProbeResult.latency_ms ?? '-'} ms
              {fallbackProbeResult.model ? ` · 模型 ${fallbackProbeResult.model}` : ''}
            </div>
            <p className="mt-1">
              {fallbackProbeResult.error_code
                ? describeAiReason(fallbackProbeResult.error_code)
                : fallbackProbeResult.message}
            </p>
            {fallbackProbeResult.error_code && (
              <div className="mt-1 font-mono text-[11px] text-slate-300">
                error_code={fallbackProbeResult.error_code} · checked_at=
                {fallbackProbeResult.checkedAt}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
