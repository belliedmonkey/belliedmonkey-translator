// src/shared/settings/AdvancedParams.jsx — 双端唯一 6 项结构化高级参数面板（BEL-358 / 选项 3D）。
//
// 6 项结构化参数（彻底移除原始 JSON #adv-custom 输入框）：
//   1. reqTranslationReasoning — 翻译时使用推理（开关）
//   2. reqMaxTokens            — 翻译最大输出 Token（含 2048 / 4096 / 8192 快捷档）
//   3. reqTranslationPrompt    — 自定义翻译提示词（多行文本）
//   4. reqTemperature          — 随机度 temperature（受 advCaps.temperature 门控）
//   5. reqTimeoutSec           — 单次请求超时（秒）
//   6. reqConcurrency          — 并发请求数
//
// 不受 !detail 门控：免费额度模式（grantActive）与一键模式用户一样可展开微调推理、Token 上限与提示词。
// 零裸 hex / 零 window.confirm / 零原始 JSON 框。

import { useEffect, useRef, useState } from 'react';
import Registry from '../../lib/registry.js';

const PRESETS = [2048, 4096, 8192];

export function clampAdvNum(raw, bounds) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const n = Number(s);
  if (!Number.isFinite(n)) return '';
  const b = Array.isArray(bounds) ? bounds : null;
  if (!b) return n;
  return Math.max(b[0], Math.min(b[1], n));
}

function clampTable() {
  const fallback = {
    reqTemperature: [0.01, 2],
    reqMaxTokens: [16, 32000],
    reqTimeoutSec: [5, 120],
    reqConcurrency: [1, 16],
  };
  try {
    if (typeof RequestShape !== 'undefined' && RequestShape.CLAMP) {
      return Object.assign({}, fallback, RequestShape.CLAMP);
    }
  } catch (_) {}
  return fallback;
}

// 供宿主 saveNow() 在自检 / 一键配置前收割当前 DOM 里的 6 项未失焦草稿。
export function readAdvancedDraft(doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d) return {};
  const cl = clampTable();
  const patch = {};
  const numFields = [
    ['adv-temperature', 'reqTemperature'],
    ['adv-max-tokens', 'reqMaxTokens'],
    ['adv-timeout', 'reqTimeoutSec'],
    ['adv-concurrency', 'reqConcurrency'],
  ];
  for (const [id, key] of numFields) {
    const el = d.getElementById(id);
    if (el) patch[key] = clampAdvNum(el.value, cl[key]);
  }
  const reas = d.getElementById('adv-translation-reasoning');
  if (reas) patch.reqTranslationReasoning = reas.checked ? 'on' : 'off';
  const pr = d.getElementById('adv-translation-prompt');
  if (pr) patch.reqTranslationPrompt = String(pr.value || '').trim();
  return patch;
}

export default function AdvancedParams({
  id,
  t: tProp,
  values,
  provider,
  apiBaseUrl,
  apiModel,
  onWrite,
  onSaved,
  defaultOpen = false,
  className,
  hidden,
}) {
  const t = tProp || ((k, fb) => fb);
  const v = values || {};
  const [open, setOpen] = useState(!!defaultOpen);
  const tempRef = useRef(null);
  const maxRef = useRef(null);
  const timeoutRef = useRef(null);
  const concRef = useRef(null);
  const promptRef = useRef(null);

  const cl = clampTable();

  let advCaps = {};
  try {
    if (typeof RequestShape !== 'undefined' && RequestShape.paramsFor && typeof WireFormat !== 'undefined') {
      const provEntry = (Registry.providers() || []).find((p) => p.id === provider);
      advCaps = RequestShape.paramsFor(
        WireFormat.resolveEndpoint(String(apiBaseUrl || '').trim(), provEntry),
        String(apiModel || '').trim(),
      ) || {};
    }
  } catch (_) { advCaps = {}; }

  // 当存储值外部变化（paintNow / 跨页同步）时同步非受控输入框；正在编辑中的框不打断。
  useEffect(() => {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const sync = (ref, val) => {
      const el = ref.current;
      if (!el || el === active) return;
      el.value = (val === '' || val == null) ? '' : String(val);
    };
    sync(tempRef, v.reqTemperature);
    sync(maxRef, v.reqMaxTokens);
    sync(timeoutRef, v.reqTimeoutSec);
    sync(concRef, v.reqConcurrency);
    sync(promptRef, v.reqTranslationPrompt || '');
  }, [v.reqTemperature, v.reqMaxTokens, v.reqTimeoutSec, v.reqConcurrency, v.reqTranslationPrompt]);

  // BEL-443：OpenRouter 激活或切换模型时自动预拉并持久化目录（无需等用户点开高级参数折叠栏）。
  // prefetchOpenRouterCatalog 内置 TTL + 并发折叠，不会反复发请求。
  useEffect(() => {
    try {
      if (typeof RequestShape === 'undefined' || !RequestShape.prefetchOpenRouterCatalog) return;
      const provEntry = (Registry.providers() || []).find((p) => p.id === provider);
      const url = (typeof WireFormat !== 'undefined' && WireFormat.resolveEndpoint)
        ? WireFormat.resolveEndpoint(String(apiBaseUrl || '').trim(), provEntry)
        : String(apiBaseUrl || '').trim();
      if (RequestShape.isOpenRouterRequest && RequestShape.isOpenRouterRequest(url, provider)) {
        RequestShape.prefetchOpenRouterCatalog(null, { model: String(apiModel || '').trim() });
      }
    } catch (_) {}
  }, [provider, apiBaseUrl, apiModel]);

  const refreshShape = () => {
    try { if (typeof RequestShape !== 'undefined' && RequestShape.refresh) RequestShape.refresh(); } catch (_) {}
  };

  const commit = async (patch, notify) => {
    if (typeof onWrite === 'function') await onWrite(patch);
    refreshShape();
    if (notify && typeof onSaved === 'function') onSaved();
  };

  const onToggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      try {
        if (typeof RequestShape !== 'undefined' && RequestShape.prefetchOpenRouterCatalog) {
          const provEntry = (Registry.providers() || []).find((p) => p.id === provider);
          const url = (typeof WireFormat !== 'undefined' && WireFormat.resolveEndpoint)
            ? WireFormat.resolveEndpoint(String(apiBaseUrl || '').trim(), provEntry)
            : String(apiBaseUrl || '').trim();
          if (!RequestShape.isOpenRouterRequest || RequestShape.isOpenRouterRequest(url, provider)) {
            RequestShape.prefetchOpenRouterCatalog(null, { model: String(apiModel || '').trim() });
          }
        }
      } catch (_) {}
    }
  };

  const onNumChange = (key) => (e) => {
    const clamped = clampAdvNum(e.target.value, cl[key]);
    if (typeof onWrite === 'function') onWrite({ [key]: clamped });
  };

  const onNumBlur = (key, ref) => async () => {
    const el = ref.current;
    if (!el) return;
    const clamped = clampAdvNum(el.value, cl[key]);
    el.value = clamped === '' ? '' : String(clamped);
    await commit({ [key]: clamped }, true);
  };

  const pickMaxPreset = async (n) => {
    if (advCaps.budget === false) return;
    if (maxRef.current) maxRef.current.value = String(n);
    await commit({ reqMaxTokens: n }, true);
  };

  const curMax = Number(v.reqMaxTokens);

  return (
    <div id={id} className={'adv-params-panel' + (className ? ' ' + className : '')} hidden={hidden}>
      <div className="field">
        <button id="btn-advanced" type="button" className="secondary"
          aria-expanded={open} onClick={onToggleOpen}>
          {t('options_advanced', '高级参数')}
        </button>
      </div>
      <div id="advanced-config" hidden={!open}>
        <div className="field row" id="notes-reasoning-row">
          <label htmlFor="adv-translation-reasoning" id="adv-translation-reasoning-label">
            {t('label_adv_translation_reasoning', '翻译时使用推理')}
          </label>
          <label className="switch">
            <input type="checkbox" id="adv-translation-reasoning"
              checked={v.reqTranslationReasoning === 'on'}
              onChange={(e) => commit({ reqTranslationReasoning: e.target.checked ? 'on' : 'off' }, false)} />
            <span className="slider" />
          </label>
          <p className="hint" id="adv-translation-reasoning-note">
            {t('options_adv_translation_reasoning_hint', '默认关闭。部分 OpenRouter 模型会把输出额度用在思考上，稍长段落可能翻不出正文。可关闭的模型会关掉推理；必须推理的模型会降到最低档。需要更强推理时再打开。')}
          </p>
        </div>

        <div className="field" id="notes-max-tokens-field">
          <label htmlFor="adv-max-tokens" id="adv-max-tokens-label">
            <span>{t('label_adv_max_tokens', '翻译最大输出 Token')}</span>
            {' '}
            <span className="optional">{t('label_optional', '（可选）')}</span>
          </label>
          <input type="number" id="adv-max-tokens" ref={maxRef} list="adv-max-tokens-presets"
            step="100" min="16" max="32000" placeholder="2000" autoComplete="off"
            defaultValue={v.reqMaxTokens === '' || v.reqMaxTokens == null ? '' : String(v.reqMaxTokens)}
            onChange={onNumChange('reqMaxTokens')}
            onBlur={onNumBlur('reqMaxTokens', maxRef)}
            disabled={advCaps.budget === false} />
          <datalist id="adv-max-tokens-presets">
            <option value="2048" />
            <option value="4096" />
            <option value="8192" />
          </datalist>
          <div className="adv-presets" role="group" aria-label={t('label_adv_max_tokens', '翻译最大输出 Token')}>
            {PRESETS.map((n) => (
              <button key={n} type="button"
                className={'adv-preset-btn' + (curMax === n ? ' active' : '')}
                disabled={advCaps.budget === false}
                onClick={() => pickMaxPreset(n)}>
                {String(n)}
              </button>
            ))}
          </div>
          <p className="hint" id="adv-max-tokens-note">
            {advCaps.budget === false
              ? t('options_adv_unsupported', '当前模型不接受此参数，本次不会发送。')
              : t('options_adv_max_tokens_hint', '只作用于翻译路径，默认 2000。可填 16–32000，也可选用 2048 / 4096 / 8192。上限高于默认思考消耗，稍长段落抬高后仍能留下译文。听译校正额度 512 不受此项影响。')}
          </p>
        </div>

        <div className="field" id="notes-translation-prompt-field">
          <label htmlFor="adv-translation-prompt" id="adv-translation-prompt-label">
            <span>{t('label_adv_translation_prompt', '自定义翻译提示词')}</span>
            {' '}
            <span className="optional">{t('label_optional', '（可选）')}</span>
          </label>
          <textarea id="adv-translation-prompt" ref={promptRef} rows={4}
            autoComplete="off" autoCapitalize="none" spellCheck={false}
            placeholder={t('options_adv_translation_prompt_placeholder', '例如：人名「Ada」保持不译；语气偏书面，适合阅读。')}
            defaultValue={v.reqTranslationPrompt || ''}
            onBlur={async (e) => {
              const cleaned = String(e.target.value || '').trim();
              e.target.value = cleaned;
              await commit({ reqTranslationPrompt: cleaned }, true);
            }} />
          <p className="hint" id="adv-translation-prompt-note">
            {t('options_adv_translation_prompt_hint', '默认空。会并入发给模型的翻译指令，用于人名、专名和阅读文风。不会开放任意 JSON 请求体。')}
          </p>
        </div>

        <div className="field">
          <label htmlFor="adv-temperature">
            <span>{t('label_adv_temperature', '随机度 temperature')}</span>
            {' '}
            <span className="optional">{t('label_optional', '（可选）')}</span>
          </label>
          <input type="number" id="adv-temperature" ref={tempRef}
            step="0.1" min="0.01" max="2" placeholder="0.3" autoComplete="off"
            defaultValue={v.reqTemperature === '' || v.reqTemperature == null ? '' : String(v.reqTemperature)}
            onChange={onNumChange('reqTemperature')}
            onBlur={onNumBlur('reqTemperature', tempRef)}
            disabled={advCaps.temperature === false} />
          <p className="hint">{t('options_adv_temperature_hint', '留空使用 0.3。数值越低译文越稳定。')}</p>
          <p className="hint" id="adv-temperature-note">
            {advCaps.temperature === false ? t('options_adv_unsupported', '当前模型不接受此参数，本次不会发送。') : ''}
          </p>
        </div>

        <div className="field">
          <label htmlFor="adv-timeout">
            <span>{t('label_adv_timeout', '单次请求超时（秒）')}</span>
            {' '}
            <span className="optional">{t('label_optional', '（可选）')}</span>
          </label>
          <input type="number" id="adv-timeout" ref={timeoutRef}
            step="5" min="5" max="120" placeholder="20" autoComplete="off"
            defaultValue={v.reqTimeoutSec === '' || v.reqTimeoutSec == null ? '' : String(v.reqTimeoutSec)}
            onChange={onNumChange('reqTimeoutSec')}
            onBlur={onNumBlur('reqTimeoutSec', timeoutRef)} />
          <p className="hint">{t('options_adv_timeout_hint', '留空使用 20 秒。自建或推理模型较慢时可调高。')}</p>
        </div>

        <div className="field">
          <label htmlFor="adv-concurrency">
            <span>{t('label_adv_concurrency', '并发请求数')}</span>
            {' '}
            <span className="optional">{t('label_optional', '（可选）')}</span>
          </label>
          <input type="number" id="adv-concurrency" ref={concRef}
            step="1" min="1" max="16" placeholder="5" autoComplete="off"
            defaultValue={v.reqConcurrency === '' || v.reqConcurrency == null ? '' : String(v.reqConcurrency)}
            onChange={onNumChange('reqConcurrency')}
            onBlur={onNumBlur('reqConcurrency', concRef)} />
          <p className="hint">{t('options_adv_concurrency_hint', '留空使用 5。被限流时调低；调高不会加速已经在等的请求。')}</p>
        </div>
      </div>
    </div>
  );
}
