// src/shared/settings/CorpusDataSection.jsx — 双端唯一「学习库与本机数据」共享段（BEL-359 / §10.10）。
//
// 收口两端所有学习库与数据卫生动作，消除 App 端能力缺口与双份维护：
//   · 50MB 云同步配额条（LearnSync.usage() + Organic 进度条）
//   · 学习库统计 + 存储压力告警（LearnStore.pressure() + LearnBackup.meta()）
//   · 3 阶段长段卡拆分（splitLongItems → healUnalignable → healByRetranslate）
//   · .mtlearn 导出 / 导入（数据可携带权，§8.2）
//   · 清理已掌握的卡 + 清空学习库（含 LearnBackup.clear + AppVault.clearInbox）
//   · 清除翻译缓存（tr:*）+ 可选语音缓存（#cache-card）
//   · 清除本机全部数据（回读验净 + App 侧连清 DocStore / AppVault / AppSecureStore / Quota / LearnSync）
//
// 全域零 window.confirm（全部走 LearnDialog.confirm）；零裸 hex。

import { useEffect, useRef, useState } from 'react';
import LearnDialog from '../dialog.jsx';
import * as Quota from '../quota.js';

export function fmtSize(n) {
  const v = Number(n) || 0;
  return v < 1024 * 1024
    ? Math.round(v / 1024) + ' KB'
    : (v / 1024 / 1024).toFixed(1) + ' MB';
}

export async function learnDbNames() {
  try {
    if (typeof indexedDB !== 'undefined' && indexedDB.databases) {
      const l = await indexedDB.databases();
      return (l || []).map((d) => d && d.name).filter((n) => n && /^mt-learn/.test(n));
    }
  } catch (_) {}
  const cur = (typeof LearnStore !== 'undefined' && LearnStore.currentDbName)
    ? LearnStore.currentDbName()
    : (typeof LearnStore !== 'undefined' ? LearnStore.DB_NAME : '');
  const names = cur ? [cur] : [];
  const alive = [];
  for (const n of names) {
    // eslint-disable-next-line no-await-in-loop
    const exists = await new Promise((r) => {
      let fresh = false;
      let req;
      setTimeout(() => r(true), 2500);
      try { req = indexedDB.open(n); } catch (_) { r(true); return; }
      req.onupgradeneeded = () => { fresh = true; };
      req.onsuccess = () => {
        try { req.result.close(); } catch (_) {}
        if (fresh) { try { indexedDB.deleteDatabase(n); } catch (_) {} }
        r(!fresh);
      };
      req.onerror = () => r(true);
    });
    if (exists) alive.push(n);
  }
  return alive;
}

export async function deleteLearnDbs() {
  const names = await learnDbNames();
  await Promise.all(names.map((n) => new Promise((r) => {
    setTimeout(r, 4000);
    let req;
    try { req = indexedDB.deleteDatabase(n); } catch (_) { r(); return; }
    req.onsuccess = r;
    req.onerror = r;
  })));
}

// 清除本机全部数据（回读定胜负，不信「没报错」）。
export async function wipeEverything(tProp) {
  const t = tProp || ((k, fb) => fb);
  const before = await new Promise((r) => {
    setTimeout(() => r([]), 3000);
    try { chrome.storage.local.get(null, (o) => r(Object.keys(o || {}))); } catch (_) { r([]); }
  });
  try { if (typeof LearnAuth !== 'undefined' && LearnAuth.signOut) await LearnAuth.signOut(); } catch (_) {}
  // LearnSync.forget() 写 IDB meta，必须排在 closeDb() + deleteLearnDbs() 之前，否则会重建 mt-learn 库。
  try { if (typeof LearnSync !== 'undefined' && LearnSync.forget) await LearnSync.forget(); } catch (_) {}
  try { if (typeof LearnStore !== 'undefined' && LearnStore.closeDb) await LearnStore.closeDb(); } catch (_) {}
  await deleteLearnDbs();
  try { if (typeof LearnBackup !== 'undefined' && LearnBackup.clear) await LearnBackup.clear(); } catch (_) {}
  try { if (typeof DocStore !== 'undefined' && DocStore.wipe) await DocStore.wipe(); } catch (_) {}
  try { if (Quota && Quota.clear) Quota.clear(); } catch (_) {}
  try { if (typeof AppVault !== 'undefined' && AppVault.clear) AppVault.clear(); } catch (_) {}
  try { if (typeof AppVault !== 'undefined' && AppVault.clearInbox) AppVault.clearInbox(); } catch (_) {}
  try {
    if (typeof AppSecureStore !== 'undefined' && AppSecureStore.clear) {
      await AppSecureStore.clear('thaiGrokSttApiKey');
    }
  } catch (_) {}
  await new Promise((r) => {
    let done = false;
    const fin = () => { if (!done) { done = true; r(); } };
    setTimeout(fin, 3000);
    try { chrome.storage.local.clear(fin); } catch (_) { fin(); }
  });
  const after = await new Promise((r) => {
    setTimeout(() => r(null), 3000);
    try { chrome.storage.local.get(null, (o) => r(o || {})); } catch (_) { r(null); }
  });
  const dbs = await learnDbNames();
  const leftover = after ? before.filter((k) => k in after)
    : [t('wipe_left_unreadable', '存储读不回来')];
  return { leftover, dbsLeft: dbs };
}

export default function CorpusDataSection({
  t: tProp,
  host = 'extension',
  signedIn = false,
  refreshTick = 0,
  ids: customIds,
  statsOverride,
  showCloudQuota = true,
  showAudioCache = false,
  ttsCacheLine = '',
  onClearTts,
  ttsClearBusy = false,
  getSettingsSnapshot,
  onNotify,
  onDataChanged,
  onAfterWipe,
}) {
  const t = tProp || ((k, fb) => fb);
  const ids = Object.assign({
    card: host === 'app' ? 'g-corpus' : 'data-card',
    stats: host === 'app' ? 'settings-counts' : 'learn-stats',
    pressure: 'learn-pressure',
    split: host === 'app' ? 'split-long' : 'btn-split-long',
    clean: host === 'app' ? 'clean-known' : 'btn-clean-known',
    clear: host === 'app' ? 'clear-learn' : 'btn-clear-learn',
    exportBtn: 'btn-export-learn',
    importBtn: 'btn-import-learn',
    importFile: 'import-file',
    cacheCard: 'cache-card',
    clearCache: 'btn-clear-cache',
    cacheStatus: 'cache-status',
    wipeHint: 'wipe-hint',
    wipeBtn: 'btn-wipe-all',
    syncUsage: host === 'app' ? 'sync-usage' : 'corpus-sync-usage',
  }, customIds || {});

  const fileRef = useRef(null);
  const busySet = useRef(new Set());
  const [, setTick] = useState(0);
  const [statsLine, setStatsLine] = useState('');
  const [pressureLine, setPressureLine] = useState('');
  const [cleanState, setCleanState] = useState({ hidden: host !== 'app', label: '' });
  const [usage, setUsage] = useState(null);
  const [cacheStatus, setCacheStatus] = useState('');

  const isBusy = (k) => busySet.current.has(k);
  const withBusy = async (k, fn) => {
    if (busySet.current.has(k)) return undefined;
    busySet.current.add(k);
    setTick((x) => x + 1);
    try { return await fn(); }
    finally { busySet.current.delete(k); setTick((x) => x + 1); }
  };

  const notify = (msg, opts) => {
    if (typeof onNotify === 'function') onNotify(msg, opts);
  };

  const refreshLocal = async () => {
    try {
      if (typeof LearnDrain !== 'undefined' && LearnDrain.run) await LearnDrain.run();
    } catch (_) {}
    try {
      if (typeof LearnStore !== 'undefined' && LearnStore.stats) {
        if (host === 'app' && LearnStore.allReviews) {
          const [st, reviews] = await Promise.all([LearnStore.stats(), LearnStore.allReviews()]);
          setStatsLine(
            st.total + ' ' + t('app_unit_cards', '张卡') + ' · '
            + reviews.length + ' ' + t('app_unit_reviews', '条复习记录')
            + ' · ' + (st.by.known || 0) + ' ' + t('app_unit_known', '已掌握'),
          );
        } else {
          const st = await LearnStore.stats();
          const due = (typeof LearnScheduler !== 'undefined' && LearnScheduler.dueCount && LearnStore.allItems)
            ? LearnScheduler.dueCount(await LearnStore.allItems(), Date.now()) : 0;
          setStatsLine(st.total
            ? t('learn_stats', '学习库 {n} 条 · 待复习 {due} · 约 {kb} KB')
              .replace('{n}', String(st.total))
              .replace('{due}', String(due))
              .replace('{kb}', String(Math.max(1, Math.round(st.approxChars / 1024))))
            : t('learn_stats_empty', '学习库为空'));
        }
      }
    } catch (_) { setStatsLine(''); }

    try {
      if (typeof LearnStore !== 'undefined' && LearnStore.pressure) {
        const p = await LearnStore.pressure();
        if (!p) {
          setPressureLine('');
          setCleanState({ hidden: host !== 'app', label: '' });
        } else {
          let msg = '';
          if (p.dropped > 0) {
            msg = t('learn_pressure_dropped', '有 {n} 条采集内容没能存下来（学习库满时会发生）。').replace('{n}', String(p.dropped));
          } else if (p.evicted > 0) {
            msg = t('learn_pressure_evicted', '学习库已满，已自动淘汰 {n} 张旧卡为新内容腾地方。').replace('{n}', String(p.evicted));
          } else if (p.atCap || p.nearCap) {
            msg = t('learn_pressure_near', '学习库快满了（{n} / {cap}）。').replace('{n}', String(p.total)).replace('{cap}', String(p.cap));
          }
          try {
            if (typeof LearnBackup !== 'undefined' && LearnBackup.meta) {
              const bm = await LearnBackup.meta();
              if (bm && bm.lastError) {
                msg += (msg ? ' ' : '') + t('learn_backup_failed', '本地备份未能写入（{why}）。学习库本身不受影响。')
                  .replace('{why}', String(bm.lastError));
              }
            }
          } catch (_) {}
          setPressureLine(msg);
          const noneReclaimable = p.reclaimable === 0;
          setCleanState({
            hidden: host !== 'app' && noneReclaimable,
            label: noneReclaimable
              ? t('app_set_clean_known', '清理已掌握的卡')
              : t('learn_clean_known_n', '清理已掌握的 {n} 张卡').replace('{n}', String(p.reclaimable)),
          });
        }
      }
    } catch (_) { setPressureLine(''); }

    if (showCloudQuota && signedIn && typeof LearnSync !== 'undefined' && LearnSync.usage) {
      try {
        const u = await LearnSync.usage();
        setUsage(u && typeof u.quota === 'number' ? u : null);
      } catch (_) { setUsage(null); }
    } else {
      setUsage(null);
    }
  };

  useEffect(() => {
    refreshLocal().catch(() => {});
  }, [refreshTick, signedIn]); // eslint-disable-line react-hooks/exhaustive-deps

  const afterMutate = async () => {
    await refreshLocal();
    if (typeof onDataChanged === 'function') await onDataChanged();
  };

  const onExport = async () => {
    await withBusy(ids.exportBtn, async () => {
      try {
        const { bytes, header } = await LearnChunk.exportBytes(Date.now());
        if (!header || !header.counts || !header.counts.cards) {
          notify(t('toast_export_empty', '还没有可导出的卡片'));
          return;
        }
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = LearnChunk.fileName(Date.now());
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        notify(t('toast_exported', '已导出 {n} 张卡片').replace('{n}', String(header.counts.cards)));
      } catch (_) {
        notify(t('toast_export_failed', '导出失败'), { error: true });
      }
    });
  };

  const onImportClick = () => { if (fileRef.current) fileRef.current.click(); };
  const onImportFile = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    await withBusy(ids.importBtn, async () => {
      try {
        const stats = await LearnChunk.importBytes(new Uint8Array(await file.arrayBuffer()));
        let msg = t('toast_imported', '已导入 {n} 张卡片').replace('{n}', String(stats.cards));
        if (stats.skipped) {
          msg += ' · ' + t('toast_import_skipped', '{n} 行无法解析已跳过').replace('{n}', String(stats.skipped));
        }
        notify(msg);
      } catch (err) {
        const c = err && err.code;
        notify(
          c === 'bad_format' ? t('toast_import_bad_format', '这不是学习库导出文件')
            : c === 'enc_unsupported' ? t('toast_import_upgrade', '这个文件来自更新版本的扩展，升级后才能导入。文件本身没有问题。')
              : t('toast_import_failed', '导入失败'),
          { error: true },
        );
      }
      await afterMutate();
    });
  };

  // §4.2 三阶段长段卡治愈：结构拆 → LLM 对齐 → 逐句重译。
  const onSplitLong = async () => {
    await withBusy(ids.split, async () => {
      const r = await LearnStore.splitLongItems().catch(() => null);
      if (!r) {
        notify(t('learn_split_failed', '拆分失败'), { error: true });
        await afterMutate();
        return;
      }
      let llm = null;
      let rt = null;
      if (r.skipped) {
        const snap = (typeof getSettingsSnapshot === 'function' ? await getSettingsSnapshot() : {}) || {};
        try {
          if (typeof LearnNotes !== 'undefined' && LearnNotes.resolveConfig) {
            LearnNotes.configure(LearnNotes.resolveConfig(snap));
            if (LearnNotes.capable()) llm = await LearnAlign.healUnalignable();
          }
        } catch (_) { llm = null; }
        try {
          if (typeof LearnAlign !== 'undefined' && LearnAlign.healByRetranslate
            && typeof TranslationAPI !== 'undefined' && TranslationAPI.translate) {
            rt = await LearnAlign.healByRetranslate((sl, target) =>
              TranslationAPI.translate(
                sl,
                target || snap.targetLang || 'zh-CN',
                snap.provider,
                String(snap.apiKey || '').trim(),
                String(snap.apiBaseUrl || '').trim(),
                String(snap.apiModel || '').trim(),
              ));
          }
        } catch (_) { rt = null; }
      }
      const healed = (llm ? llm.split : 0) + (rt ? rt.split : 0);
      const parents = r.parents + healed;
      const children = r.children + (llm ? llm.children : 0) + (rt ? rt.children : 0);
      const skipped = Math.max(0, r.skipped - healed);
      if (!parents && !skipped) {
        notify(t('learn_split_none', '没有可拆分的长段卡'));
      } else {
        let msg = t('learn_split_done', '已把 {p} 张长段卡拆成 {c} 张句子卡')
          .replace('{p}', String(parents)).replace('{c}', String(children));
        if (skipped) {
          msg += t('learn_split_skipped', '（{k} 张译文对不齐，保持原样）').replace('{k}', String(skipped));
        }
        notify(msg, { duration: 4000 });
      }
      await afterMutate();
    });
  };

  const onCleanKnown = async () => {
    await withBusy(ids.clean, async () => {
      const n = await LearnStore.clearKnown().catch(() => -1);
      if (n < 0) {
        notify(t('toast_learn_clear_failed', '清空失败'), { error: true });
      } else if (n === 0) {
        notify(t('app_set_clean_none', '没有可清理的卡'));
      } else {
        notify(t('toast_learn_cleaned', '已清理 {n} 张已掌握的卡').replace('{n}', String(n)));
      }
      await afterMutate();
    });
  };

  const onClearLearn = async () => {
    await withBusy(ids.clear, async () => {
      if (!(await LearnDialog.confirm(
        t('learn_clear_confirm', '清空学习库？所有已采集的句子与复习进度都会被删除，且无法恢复。'),
        { danger: true },
      ))) return;
      try {
        await LearnStore.clearAll();
        if (typeof LearnBackup !== 'undefined' && LearnBackup.clear) {
          try { await LearnBackup.clear(); } catch (_) {}
        }
        try { if (typeof AppVault !== 'undefined' && AppVault.clearInbox) AppVault.clearInbox(); } catch (_) {}
        notify(t('toast_learn_cleared', '学习库已清空'));
      } catch (_) {
        notify(t('toast_learn_clear_failed', '清空失败'), { error: true });
      }
      await afterMutate();
    });
  };

  const onClearCache = async () => {
    await withBusy(ids.clearCache, async () => {
      setCacheStatus(t('toast_clearing', '清除中…'));
      await new Promise((done) => {
        chrome.storage.local.get(null, (items) => {
          const keys = Object.keys(items || {}).filter((k) => k.startsWith('tr:'));
          if (keys.length === 0) {
            setCacheStatus(t('toast_cache_empty', '缓存为空'));
            done();
            return;
          }
          chrome.storage.local.remove(keys, () => {
            setCacheStatus(t('toast_cache_cleared', '缓存已清除') + ` (${keys.length})`);
            notify(t('toast_cache_cleared', '缓存已清除'));
            done();
          });
        });
      });
    });
  };

  const onWipeAll = async () => {
    await withBusy(ids.wipeBtn, async () => {
      if (!(await LearnDialog.confirm(
        t('options_wipe_confirm', '清除这台设备上的全部数据？API Key、全部设置、已采集的句子与复习进度都会被删除，并会退出登录。此操作无法撤销。\n\n已同步到云端的内容不受影响 —— 重新登录会把它们同步回来。'),
        { danger: true },
      ))) return;
      const r = await wipeEverything(t).catch((e) => ({
        leftover: ['(' + ((e && e.message) || e) + ')'],
        dbsLeft: [],
      }));
      if (r.leftover.length || r.dbsLeft.length) {
        const what = r.leftover.concat(r.dbsLeft).slice(0, 4).join('、');
        notify(
          t('toast_wipe_failed_what', '没有清干净，还剩：{what}。请再试一次。').replace('{what}', what),
          { duration: 6000, error: true },
        );
        return;
      }
      if (typeof onAfterWipe === 'function') await onAfterWipe();
    });
  };

  const usagePct = usage && usage.quota > 0
    ? Math.max(0, Math.min(100, (usage.bytes / usage.quota) * 100)) : 0;
  const usageText = usage
    ? t('sync_usage', '云端已用 {used} / {quota} · {n} 个数据块')
      .replace('{used}', fmtSize(usage.bytes))
      .replace('{quota}', fmtSize(usage.quota))
      .replace('{n}', String(usage.chunks || 0))
    : '';

  const btnCls = host === 'app' ? 'secondary' : '';
  const dangerCls = host === 'app' ? 'secondary danger' : 'btn-danger';

  return (
    <>
      <section className={host === 'app' ? 'sgroup' : 'card'} id={ids.card}>
        {host === 'app'
          ? <h3 id="corpus-title">{t('app_set_corpus', '学习库')}</h3>
          : <h2>{t('data_section', '学习库')}</h2>}

        {showCloudQuota && usage ? (
          <div className="corpus-quota-box" id={ids.syncUsage}>
            <div className="cache-status">{usageText}</div>
            <div className="settings-quota-bar" aria-hidden="true">
              <div className="settings-quota-fill" style={{ width: usagePct + '%' }} />
            </div>
          </div>
        ) : null}

        <div id={ids.stats} className={host === 'app' ? 'counts' : 'cache-status'}>
          {statsOverride != null ? statsOverride : statsLine}
        </div>
        <div id={ids.pressure} className="cache-status" hidden={!pressureLine}>{pressureLine}</div>

        <div className="corpus-actions">
          <button id={ids.exportBtn} type="button" className={btnCls}
            disabled={isBusy(ids.exportBtn)} onClick={onExport}>
            {t('learn_export', '导出学习库')}
          </button>
          <button id={ids.importBtn} type="button" className={btnCls}
            disabled={isBusy(ids.importBtn)} onClick={onImportClick}>
            {t('learn_import', '从文件导入')}
          </button>
          <input type="file" id={ids.importFile} ref={fileRef}
            accept=".mtlearn,.jsonl,.gz" hidden onChange={onImportFile} />

          <button id={ids.split} type="button" className={btnCls}
            disabled={isBusy(ids.split)} onClick={onSplitLong}>
            {t('learn_split_long', '拆分长段卡')}
          </button>
          <button id={ids.clean} type="button" className={btnCls}
            hidden={cleanState.hidden} disabled={isBusy(ids.clean)} onClick={onCleanKnown}>
            {cleanState.label || t('app_set_clean_known', '清理已掌握的卡')}
          </button>
          <button id={ids.clear} type="button" className={dangerCls}
            disabled={isBusy(ids.clear)} onClick={onClearLearn}>
            {t('learn_clear', '清空学习库')}
          </button>
        </div>
      </section>

      <section className={host === 'app' ? 'sgroup' : 'card'} id={ids.cacheCard}>
        {host === 'app'
          ? <h3>{t('options_cache_section', '缓存管理')}</h3>
          : <h2>{t('options_cache_section', '缓存管理')}</h2>}
        <p className={host === 'app' ? 'note' : 'hint'}>
          {t('options_cache_hint', '翻译结果会缓存 12 小时以减少 API 请求。')}
        </p>
        <div className="corpus-actions">
          <button id={ids.clearCache} type="button" className={dangerCls}
            disabled={isBusy(ids.clearCache)} onClick={onClearCache}>
            {t('options_clear_cache', '清除翻译缓存')}
          </button>
        </div>
        <div id={ids.cacheStatus} className="cache-status">{cacheStatus}</div>

        {showAudioCache ? (
          <>
            <div id="tts-cache" className="cache-status">{ttsCacheLine}</div>
            <div className="corpus-actions">
              <button id="btn-clear-tts" type="button" className={dangerCls}
                disabled={ttsClearBusy} onClick={onClearTts}>
                {t('tts_clear_cache', '清空语音缓存')}
              </button>
            </div>
          </>
        ) : null}

        <p id={ids.wipeHint} className="note">
          {host === 'app'
            ? t('app_wipe_hint', '清除本机学习库、文档、离线缓存与密钥；云端已同步的数据不受影响。')
            : t('options_wipe_hint_ext', '卸载扩展会自动清除扩展本地存储；若要在不卸载前清空本机学习库、缓存与密钥，点此即可。')}
        </p>
        <div className="corpus-actions">
          <button id={ids.wipeBtn} type="button" className={dangerCls}
            disabled={isBusy(ids.wipeBtn)} onClick={onWipeAll}>
            {t('options_wipe_all', '清除本机全部数据')}
          </button>
        </div>
      </section>
    </>
  );
}
