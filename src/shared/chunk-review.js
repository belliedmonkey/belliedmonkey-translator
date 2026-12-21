// src/shared/chunk-review.js — BEL-478 / BEL-479 / BEL-480 (M-01) Chunk（语块）学习法共享视图
// 供 App (#review-view) 与扩展复习页 (learn/review.html) 共用同一份字节。
// 约束：零 innerHTML（全部 createElement + textContent），零硬编码中文（全部经 t() 走 _locales），
// 所有 IO 按钮在途 disabled（UX-02），三形态单一断点 @media (min-width: 720px)。
// 本地优先隐私契约（D4）：微输出与 1 分钟独白录音仅驻留当前页面内存（Blob URL 随时 revoke），
// 绝不写入 IndexedDB、绝不上传、绝不同步；绝不使用浏览器内置 SpeechRecognition。

export function createChunkView(opts) {
  const {
    root,
    t,
    onUpdateChunk,
    onPlayItem,
    onPlayText,
    onStopAudio,
    onOpenMedia,
    onStartPodcast,
    onGetCachedNote,
    onFetchNote,
    onReviewExamples,
    onStartMic,
    onStartLocalAsr,
  } = opts;

  const REC_WALL_LIMIT = 60;

  const state = {
    items: [],
    sources: new Map(),
    today: '',
    ttsReady: false,
    podcastReady: false,
    notesCapable: false,
    micReady: false,
    localAsrReady: false,
    subview: 'today',        // 'today' | 'scenes' | 'wall'
    maskForeign: false,
    revealed: new Set(),
    rate: 0.8,               // §9.11.5 (BEL-479): 0.8x slow shadowing default in Chunk mode
    loopingId: '',
    loopEpoch: 0,
    selectedId: '',
    pickerOpen: null,        // null = auto open when active < CHUNK_DAILY_GOAL
    activeScene: 'all',
    notice: '',
    busyIds: new Set(),
    savedIds: new Set(),
    drafts: new Map(),       // itemId -> { scene, cue, examples: [s0, s1, s2] }
    noteCache: new Map(),    // itemId -> { status: 'loading'|'loaded'|'none'|'error', data, err }
    feedbackMap: new Map(),  // itemId -> { busy, text, err }
    wallChecked: new Set(),
    // Ephemeral in-memory recording state (D4 — never persisted or synced)
    recHandle: null,
    recScope: '',            // '' | 'card' | 'wall'
    recItemId: '',
    recSec: 0,
    recTimer: 0,
    recErr: '',
    recAudio: null,
    recPlayingScope: '',
    cardRecUrl: '',
    cardRecItemId: '',
    wallRecUrl: '',
    // App-only local offline ASR dictation state (D4)
    asrHandle: null,
    asrItemId: '',
    asrPartial: '',
    asrErr: '',
  };

  function revokeUrl(url) {
    if (!url) return;
    try { if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(url); } catch (_) {}
  }

  function stopRecPlayback() {
    if (state.recAudio) {
      try { state.recAudio.pause(); } catch (_) {}
      state.recAudio = null;
    }
    state.recPlayingScope = '';
  }

  function clearCardRec() {
    if (state.recPlayingScope === 'card') stopRecPlayback();
    revokeUrl(state.cardRecUrl);
    state.cardRecUrl = '';
    state.cardRecItemId = '';
  }

  function clearWallRec() {
    if (state.recPlayingScope === 'wall') stopRecPlayback();
    revokeUrl(state.wallRecUrl);
    state.wallRecUrl = '';
  }

  function cancelRecording() {
    if (state.recTimer) { clearInterval(state.recTimer); state.recTimer = 0; }
    if (state.recHandle) {
      const h = state.recHandle;
      state.recHandle = null;
      try { h.cancel(); } catch (_) {}
    }
    state.recScope = '';
    state.recItemId = '';
    state.recSec = 0;
  }

  function stopLocalAsr() {
    if (state.asrHandle) {
      const h = state.asrHandle;
      state.asrHandle = null;
      try { h.close(); } catch (_) {}
    }
    state.asrItemId = '';
    state.asrPartial = '';
  }

  function stopLoop() {
    if (!state.loopingId) return;
    state.loopEpoch++;
    state.loopingId = '';
    if (onStopAudio) { try { onStopAudio(); } catch (_) {} }
  }

  function cleanup() {
    stopLoop();
    cancelRecording();
    stopRecPlayback();
    stopLocalAsr();
    clearCardRec();
    clearWallRec();
  }

  async function toggleLoop(item) {
    if (!item || !onPlayItem) return;
    if (state.loopingId === item.id) {
      stopLoop();
      render();
      return;
    }
    stopLoop();
    const myEpoch = ++state.loopEpoch;
    state.loopingId = item.id;
    state.rate = 0.8;
    render();
    try {
      for (let i = 0; i < 5; i++) {
        if (state.loopEpoch !== myEpoch) return;
        const r = await onPlayItem(item, { rate: 0.8 });
        if (state.loopEpoch !== myEpoch) return;
        if (r && r.ok === false) break;
        if (r && r.done) {
          await r.done;
          if (state.loopEpoch !== myEpoch) return;
        }
        if (i < 4) {
          await new Promise((res) => setTimeout(res, 1100));
        }
      }
    } finally {
      if (state.loopEpoch === myEpoch) {
        state.loopingId = '';
        render();
      }
    }
  }

  async function toggleMicRecording(scope, itemId) {
    if (!onStartMic) return;
    state.recErr = '';
    if (state.recHandle && state.recScope === scope) {
      const h = state.recHandle;
      state.recHandle = null;
      if (state.recTimer) { clearInterval(state.recTimer); state.recTimer = 0; }
      state.recScope = '';
      state.recItemId = '';
      render();
      try {
        const out = await h.stop();
        if (out && out.blob && out.blob.size > 0 && typeof URL !== 'undefined' && URL.createObjectURL) {
          const url = URL.createObjectURL(out.blob);
          if (scope === 'card') {
            clearCardRec();
            state.cardRecUrl = url;
            state.cardRecItemId = itemId || '';
          } else {
            clearWallRec();
            state.wallRecUrl = url;
          }
        }
      } catch (_) {
        state.recErr = t('chunk_mic_err', '无法访问麦克风，请检查麦克风权限后重试。');
      }
      render();
      return;
    }

    stopLoop();
    stopRecPlayback();
    cancelRecording();
    try {
      const h = await onStartMic();
      state.recHandle = h;
      state.recScope = scope;
      state.recItemId = itemId || '';
      state.recSec = 0;
      state.recTimer = setInterval(() => {
        state.recSec += 1;
        if (scope === 'wall' && state.recSec >= REC_WALL_LIMIT) {
          toggleMicRecording('wall', '');
          return;
        }
        const badge = document.getElementById(scope === 'wall' ? 'chunk-wall-timer' : 'chunk-mic-timer');
        if (badge) badge.textContent = fmtSec(state.recSec);
      }, 1000);
      render();
    } catch (e) {
      state.recErr = (e && e.code === 'mic_denied')
        ? t('chunk_mic_denied', '麦克风权限被拒绝，可在系统或浏览器设置中开启。')
        : t('chunk_mic_err', '无法访问麦克风，请检查麦克风权限后重试。');
      render();
    }
  }

  function playRecUrl(scope, url) {
    if (!url || typeof Audio === 'undefined') return;
    if (state.recPlayingScope === scope) {
      stopRecPlayback();
      render();
      return;
    }
    stopLoop();
    stopRecPlayback();
    try {
      const a = new Audio(url);
      state.recAudio = a;
      state.recPlayingScope = scope;
      a.addEventListener('ended', () => {
        if (state.recAudio === a) { state.recAudio = null; state.recPlayingScope = ''; render(); }
      });
      a.addEventListener('error', () => {
        if (state.recAudio === a) { state.recAudio = null; state.recPlayingScope = ''; render(); }
      });
      a.play().catch(() => {
        if (state.recAudio === a) { state.recAudio = null; state.recPlayingScope = ''; render(); }
      });
      render();
    } catch (_) {
      stopRecPlayback();
    }
  }

  function fmtSec(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return String(m) + ':' + String(r).padStart(2, '0');
  }

  function getDraft(item) {
    if (!item) return { scene: '', cue: '', examples: ['', '', ''] };
    if (state.drafts.has(item.id)) return state.drafts.get(item.id);
    const ch = item.chunk || {};
    const curEx = Array.isArray(ch.examples) ? ch.examples : [];
    return {
      scene: ch.scene || '',
      cue: ch.cue || '',
      examples: [curEx[0] || '', curEx[1] || '', curEx[2] || ''],
    };
  }

  function setDraftField(item, patch) {
    const cur = getDraft(item);
    const next = Object.assign({}, cur, patch);
    state.drafts.set(item.id, next);
  }

  function fillExampleSlot(item, text) {
    const clean = LearnModel.normText(text || '');
    if (!item || !clean) return;
    const d = getDraft(item);
    const ex = d.examples.slice(0, 3);
    while (ex.length < 3) ex.push('');
    let idx = ex.findIndex((x) => !LearnModel.normText(x));
    if (idx < 0) idx = 2;
    ex[idx] = ex[idx] ? (ex[idx] + ' ' + clean).slice(0, LearnModel.CHUNK_MAX_EXAMPLE_LEN) : clean.slice(0, LearnModel.CHUNK_MAX_EXAMPLE_LEN);
    state.drafts.set(item.id, Object.assign({}, d, { examples: ex }));
  }

  function toggleLocalAsr(item) {
    if (!item || !onStartLocalAsr) return;
    state.asrErr = '';
    if (state.asrHandle && state.asrItemId === item.id) {
      const h = state.asrHandle;
      if (state.asrPartial) fillExampleSlot(item, state.asrPartial);
      try { if (h.cut) h.cut(); } catch (_) {}
      stopLocalAsr();
      render();
      return;
    }
    stopLoop();
    cancelRecording();
    stopLocalAsr();
    state.asrItemId = item.id;
    state.asrPartial = '';
    const lang = (item.lang && item.lang !== 'und') ? item.lang : '';
    try {
      state.asrHandle = onStartLocalAsr(lang, (kind, text) => {
        if (state.asrItemId !== item.id) return;
        if (kind === 'partial') {
          state.asrPartial = text || '';
          const liveEl = document.getElementById('chunk-asr-live');
          if (liveEl) liveEl.textContent = state.asrPartial;
        } else if (kind === 'final' && text) {
          state.asrPartial = '';
          fillExampleSlot(item, text);
          stopLocalAsr();
          render();
        } else if (kind === 'error') {
          state.asrErr = t('chunk_asr_err', '本机离线语音转写暂不可用，请直接打字或使用录音回放。');
          stopLocalAsr();
          render();
        }
      });
      render();
    } catch (_) {
      state.asrErr = t('chunk_asr_err', '本机离线语音转写暂不可用，请直接打字或使用录音回放。');
      stopLocalAsr();
      render();
    }
  }

  function loadCachedNote(itemId) {
    if (!itemId || !onGetCachedNote) return;
    const prev = state.noteCache.get(itemId);
    if (prev && (prev.status === 'loading' || prev.status === 'loaded' || prev.status === 'none')) return;
    state.noteCache.set(itemId, { status: 'loading', data: null, err: '' });
    Promise.resolve(onGetCachedNote(itemId)).then((hit) => {
      const cur = state.noteCache.get(itemId);
      if (cur && cur.status === 'loaded') return;
      if (hit && hit.data) {
        state.noteCache.set(itemId, { status: 'loaded', data: hit.data, err: '' });
      } else {
        state.noteCache.set(itemId, { status: 'none', data: null, err: '' });
      }
      if (root && !root.hidden && state.selectedId === itemId) render();
    }).catch(() => {
      state.noteCache.set(itemId, { status: 'none', data: null, err: '' });
    });
  }

  async function fetchChunkNote(item, force) {
    if (!item || !onFetchNote) return;
    const cur = state.noteCache.get(item.id);
    if (cur && cur.status === 'loading') return;
    const prevData = (cur && cur.data) || null;
    state.noteCache.set(item.id, { status: 'loading', data: prevData, err: '' });
    render();
    try {
      const r = await onFetchNote(item, { force: !!force });
      state.noteCache.set(item.id, { status: 'loaded', data: r && r.data ? r.data : null, err: '' });
    } catch (e) {
      const msg = (e && e.code === 'credit_exhausted')
        ? t('chunk_notes_err_credit', '免费额度已用完，填入自己的 API Key 即可继续解析。')
        : t('chunk_notes_err', '语块解析没能完成，请稍后重试。');
      state.noteCache.set(item.id, { status: prevData ? 'loaded' : 'error', data: prevData, err: msg });
    }
    if (root && !root.hidden) render();
  }

  async function runExampleFeedback(item) {
    if (!item || !onReviewExamples) return;
    const d = getDraft(item);
    const list = (d.examples || []).map((x) => LearnModel.normText(x)).filter(Boolean);
    if (!list.length) return;
    state.feedbackMap.set(item.id, { busy: true, text: '', err: '' });
    render();
    try {
      const r = await onReviewExamples(item, list);
      state.feedbackMap.set(item.id, { busy: false, text: (r && r.feedback) || '', err: '' });
    } catch (e) {
      const err = (e && e.code === 'credit_exhausted')
        ? t('chunk_notes_err_credit', '免费额度已用完，填入自己的 API Key 即可继续解析。')
        : t('chunk_ex_feedback_err', '地道度检查没能完成，请稍后重试。');
      state.feedbackMap.set(item.id, { busy: false, text: '', err });
    }
    if (root && !root.hidden) render();
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function sceneLabel(sc) {
    if (!sc || sc === 'unassigned') return t('chunk_scene_unassigned', '未分类');
    if (sc === 'all') return t('chunk_scene_all', '全部');
    if (sc.startsWith('custom:')) return sc.slice(7);
    const map = {
      daily: t('chunk_scene_daily', '日常'),
      social: t('chunk_scene_social', '社交'),
      work: t('chunk_scene_work', '职场'),
      emotion: t('chunk_scene_emotion', '情绪'),
      opinion: t('chunk_scene_opinion', '观点'),
      story: t('chunk_scene_story', '经历'),
      help: t('chunk_scene_help', '求助'),
    };
    return map[sc] || sc;
  }

  function kindLabel(k) {
    const map = {
      collocation: t('chunk_kind_collocation', '固定搭配'),
      phrase: t('chunk_kind_phrase', '短语块'),
      frame: t('chunk_kind_frame', '框架块 Frame'),
      expression: t('chunk_kind_expression', '整句表达'),
    };
    return map[k] || map.phrase;
  }

  function sourceCaption(item) {
    const src = item && item.sourceId ? state.sources.get(item.sourceId) : null;
    if (src && src.title) return src.title;
    if (src && src.url) {
      try { return new URL(src.url).hostname; } catch (_) { return src.url; }
    }
    return '';
  }

  function isMediaCard(item) {
    return !!(item && item.anchor && item.anchor.k === 'media');
  }

  function showNotice(msg) {
    state.notice = msg || '';
    render();
  }

  async function mutateChunk(item, patch, noticeMsg) {
    if (!item || state.busyIds.has(item.id)) return;
    state.busyIds.add(item.id);
    render();
    try {
      const updated = await onUpdateChunk(item.id, patch);
      if (updated) {
        state.items = state.items.map((x) => (x.id === updated.id ? updated : x));
        state.drafts.delete(updated.id);
        if (updated.chunk && updated.chunk.focus) state.selectedId = updated.id;
        state.savedIds.add(updated.id);
        setTimeout(() => {
          state.savedIds.delete(updated.id);
          if (root && !root.hidden) render();
        }, 1600);
      }
      if (noticeMsg !== undefined) state.notice = noticeMsg;
    } finally {
      state.busyIds.delete(item.id);
      render();
    }
  }

  function buildOrigBlock(item) {
    const hidden = state.maskForeign && !state.revealed.has(item.id);
    if (hidden) {
      const btn = el('button', 'chunk-mask-box', t('chunk_mask_tap', '点此回想并揭示原文'));
      btn.type = 'button';
      btn.setAttribute('data-chunk-reveal', item.id);
      btn.addEventListener('click', () => {
        state.revealed.add(item.id);
        render();
      });
      return btn;
    }
    return el('p', 'chunk-orig', item.text || '');
  }

  function buildActionRow(item) {
    const row = el('div', 'chunk-actions');
    if (isMediaCard(item) && onOpenMedia) {
      const mediaBtn = el('button', 'chunk-btn', t('chunk_media_open', '跳原视频时间戳'));
      mediaBtn.type = 'button';
      mediaBtn.addEventListener('click', () => onOpenMedia(item, state.sources.get(item.sourceId)));
      row.append(mediaBtn);
    } else if (state.ttsReady && onPlayItem) {
      const rateTag = state.rate === 0.8 ? ' (0.8x)' : ' (1.0x)';
      const playBtn = el('button', 'chunk-btn chunk-btn-sage', t('chunk_audio_play', '听一遍') + rateTag);
      playBtn.type = 'button';
      playBtn.setAttribute('data-chunk-play', item.id);
      playBtn.addEventListener('click', async () => {
        stopLoop();
        playBtn.disabled = true;
        try { await onPlayItem(item, { rate: state.rate }); } finally { playBtn.disabled = false; }
      });
      row.append(playBtn);

      const isLoop = state.loopingId === item.id;
      const loopBtn = el(
        'button',
        'chunk-btn' + (isLoop ? ' chunk-btn-accent-on' : ''),
        isLoop ? t('chunk_loop_stop', '停止循环') : t('chunk_loop_start', '0.8x 跟读循环')
      );
      loopBtn.type = 'button';
      loopBtn.setAttribute('data-chunk-loop', item.id);
      loopBtn.addEventListener('click', () => { toggleLoop(item); });
      row.append(loopBtn);
    }
    return row;
  }

  function buildChunkNotesSection(item) {
    // Stage B fix (BEL-481): while maskForeign is active and this card has not been
    // revealed yet, suppress cached foreign chunks/synonyms so active recall isn't spoiled.
    if (state.maskForeign && !state.revealed.has(item.id)) return null;
    const rec = state.noteCache.get(item.id);
    const hasData = !!(rec && rec.data);
    // Strict capability gate (§9.2 / AGENTS.md Rule 2): no chat engine & no cached note => render nothing.
    if (!state.notesCapable && !hasData) return null;

    const box = el('div', 'chunk-notes-panel');
    box.id = 'chunk-notes-panel';

    const loading = !!(rec && rec.status === 'loading');
    const head = el('div', 'chunk-row-between');
    head.append(el('span', 'chunk-label', t('chunk_notes_title', '语块深度解析')));

    if (hasData) {
      const hasRichChunks = Array.isArray(rec.data.chunks) && rec.data.chunks.length > 0;
      if (!hasRichChunks && state.notesCapable) {
        const upBtn = el('button', 'chunk-btn', loading
          ? t('chunk_notes_loading', '解析中…')
          : t('chunk_notes_upgrade', '升级为 4 类语块解析（1 次调用）'));
        upBtn.type = 'button';
        upBtn.id = 'chunk-notes-refresh';
        upBtn.disabled = loading;
        upBtn.addEventListener('click', () => fetchChunkNote(item, true));
        head.append(upBtn);
      }
      box.append(head);

      if (hasRichChunks) {
        const list = el('div', 'chunk-notes-list');
        for (const ch of rec.data.chunks) {
          const row = el('div', 'chunk-note-item');
          const top = el('div', 'chunk-chips');
          top.append(
            el('span', 'chunk-badge chunk-badge-sage', kindLabel(ch.k)),
            el('strong', 'chunk-note-term', ch.t)
          );
          row.append(top);
          row.append(el('div', 'chunk-note-gloss', ch.g));
          if (ch.frame) {
            row.append(el('div', 'chunk-frame', t('chunk_notes_frame_prefix', '句型框架：') + ch.frame));
          }
          if (ch.cue) {
            row.append(el('div', 'chunk-meta', t('chunk_notes_cue_prefix', '触发时机：') + ch.cue));
          }
          if (Array.isArray(ch.alts) && ch.alts.length) {
            const altsRow = el('div', 'chunk-chips chunk-alts-row');
            altsRow.append(el('span', 'chunk-meta', t('chunk_notes_alts_label', '同义替换：')));
            for (const alt of ch.alts) {
              if (state.ttsReady && onPlayText) {
                const pill = el('button', 'chunk-alt-pill', '🔊 ' + alt);
                pill.type = 'button';
                pill.setAttribute('data-chunk-alt', alt);
                pill.addEventListener('click', async () => {
                  stopLoop();
                  pill.disabled = true;
                  try {
                    const r = await onPlayText(alt, item.lang || '', { rate: state.rate });
                    if (r && r.done) await r.done;
                  } finally { pill.disabled = false; }
                });
                altsRow.append(pill);
              } else {
                altsRow.append(el('span', 'chunk-badge', alt));
              }
            }
            row.append(altsRow);
          }
          list.append(row);
        }
        box.append(list);
      } else {
        // Legacy v2 cache without `chunks` — render cleanly with zero forced re-billing (D3 Scheme A1)
        const legacy = el('div', 'chunk-notes-list');
        for (const p of (rec.data.phrases || [])) {
          const row = el('div', 'chunk-note-item');
          row.append(el('strong', 'chunk-note-term', p.p), el('div', 'chunk-note-gloss', p.g));
          legacy.append(row);
        }
        for (const w of (rec.data.words || []).slice(0, 4)) {
          const row = el('div', 'chunk-note-item');
          row.append(el('strong', 'chunk-note-term', w.w), el('div', 'chunk-note-gloss', w.g));
          legacy.append(row);
        }
        if (rec.data.grammar) {
          legacy.append(el('div', 'chunk-meta', rec.data.grammar));
        }
        box.append(legacy);
      }
    } else {
      box.append(head);
      const fetchBtn = el('button', 'chunk-btn chunk-btn-sage', loading
        ? t('chunk_notes_loading', '解析中…')
        : t('chunk_notes_fetch', '解析语块与同义替换'));
      fetchBtn.type = 'button';
      fetchBtn.id = 'chunk-notes-fetch';
      fetchBtn.disabled = loading;
      fetchBtn.addEventListener('click', () => fetchChunkNote(item, false));
      box.append(fetchBtn);
      box.append(el('p', 'chunk-meta', t('chunk_notes_cost', '使用你配置的 API，一次调用永久缓存（不自动批量消耗）')));
    }

    if (rec && rec.err) {
      const errEl = el('p', 'chunk-err', rec.err);
      errEl.id = 'chunk-notes-err';
      box.append(errEl);
    }
    return box;
  }

  function renderTopControls(focusInfo, summary) {
    const bar = el('div', 'chunk-toolbar');

    const tabs = el('div', 'chunk-subtabs');
    tabs.setAttribute('role', 'tablist');

    const todayBtn = el(
      'button',
      'chunk-subtab' + (state.subview === 'today' ? ' active' : ''),
      t('chunk_tab_today', '今日精练') + ' (' + focusInfo.activeCount + '/' + LearnModel.CHUNK_DAILY_GOAL + ')'
    );
    todayBtn.type = 'button';
    todayBtn.id = 'chunk-tab-today';
    todayBtn.setAttribute('role', 'tab');
    todayBtn.setAttribute('aria-selected', state.subview === 'today' ? 'true' : 'false');
    todayBtn.addEventListener('click', () => { state.subview = 'today'; render(); });

    const scenesBtn = el(
      'button',
      'chunk-subtab' + (state.subview === 'scenes' ? ' active' : ''),
      t('chunk_tab_scenes', '场景库') + ' (' + summary.total + ')'
    );
    scenesBtn.type = 'button';
    scenesBtn.id = 'chunk-tab-scenes';
    scenesBtn.setAttribute('role', 'tab');
    scenesBtn.setAttribute('aria-selected', state.subview === 'scenes' ? 'true' : 'false');
    scenesBtn.addEventListener('click', () => { state.subview = 'scenes'; render(); });

    tabs.append(todayBtn, scenesBtn);

    const right = el('div', 'chunk-toolbar-right');
    const maskBtn = el(
      'button',
      'chunk-btn' + (state.maskForeign ? ' chunk-btn-accent-on' : ''),
      state.maskForeign ? t('chunk_mask_off', '显示外文') : t('chunk_mask_on', '遮外文')
    );
    maskBtn.type = 'button';
    maskBtn.id = 'chunk-mask-toggle';
    maskBtn.setAttribute('aria-pressed', state.maskForeign ? 'true' : 'false');
    maskBtn.addEventListener('click', () => {
      state.maskForeign = !state.maskForeign;
      if (state.maskForeign) state.revealed.clear();
      render();
    });
    right.append(maskBtn);

    if (state.ttsReady) {
      const rateBtn = el(
        'button',
        'chunk-btn' + (state.rate === 0.8 ? ' chunk-btn-sage' : ''),
        state.rate === 0.8 ? t('drive_rate_slow', '🐢 0.8x 跟读') : t('drive_rate_normal', '⚡ 1.0x 原速')
      );
      rateBtn.type = 'button';
      rateBtn.id = 'chunk-rate-toggle';
      rateBtn.addEventListener('click', () => {
        state.rate = state.rate === 0.8 ? 1 : 0.8;
        render();
      });
      right.append(rateBtn);
    }

    const wallBtn = el(
      'button',
      'chunk-btn' + (state.subview === 'wall' ? ' chunk-btn-accent-on' : ''),
      t('chunk_wall_toggle', '🗓 独白墙')
    );
    wallBtn.type = 'button';
    wallBtn.id = 'chunk-wall-toggle';
    wallBtn.setAttribute('aria-pressed', state.subview === 'wall' ? 'true' : 'false');
    wallBtn.addEventListener('click', () => {
      state.subview = state.subview === 'wall' ? 'today' : 'wall';
      render();
    });
    right.append(wallBtn);

    if (state.subview === 'today') {
      const open = state.pickerOpen !== null ? state.pickerOpen : focusInfo.activeCount < LearnModel.CHUNK_DAILY_GOAL;
      const pickToggle = el(
        'button',
        'chunk-btn' + (open ? ' chunk-btn-sage' : ''),
        open ? t('chunk_picker_hide', '收起挑拣') : t('chunk_picker_toggle', '挑语块')
      );
      pickToggle.type = 'button';
      pickToggle.id = 'chunk-picker-toggle';
      pickToggle.addEventListener('click', () => {
        state.pickerOpen = !open;
        render();
      });
      right.append(pickToggle);
    }

    bar.append(tabs, right);
    return bar;
  }

  function renderPicker(focusInfo) {
    const open = state.pickerOpen !== null ? state.pickerOpen : focusInfo.activeCount < LearnModel.CHUNK_DAILY_GOAL;
    if (!open) return null;

    const panel = el('section', 'chunk-panel chunk-picker');
    panel.id = 'chunk-picker';

    const head = el('div', 'chunk-row-between');
    head.append(
      el('h2', 'chunk-h2', t('chunk_picker_title', '从最近读过的句子里挑今日 2–3 句')),
      el('span', 'chunk-badge chunk-badge-accent',
        t('chunk_focus_count', '今日精选 {n}/3').replace('{n}', String(focusInfo.activeCount)))
    );
    panel.append(head);
    panel.append(el('p', 'chunk-hint', t('chunk_picker_hint', '金标准：每个词都认识，但凑在一起你想不到这么说')));

    const pool = LearnModel.chunkPickerPool(state.items, 10);
    if (!pool.length) {
      panel.append(el('p', 'chunk-hint', t('chunk_picker_empty', '最近采集的句子都已加入精选，继续阅读或看视频就会有新句子进来。')));
      return panel;
    }

    const list = el('div', 'chunk-picker-list');
    for (const item of pool) {
      const row = el('div', 'chunk-picker-item');
      const copy = el('div', 'chunk-picker-copy');
      const src = sourceCaption(item);
      if (src) copy.append(el('div', 'chunk-meta', src));
      copy.append(el('div', 'chunk-picker-orig', item.text || ''));
      if (item.tr) copy.append(el('div', 'chunk-picker-tr', item.tr));

      const btn = el('button', 'chunk-btn chunk-btn-primary', t('chunk_focus_add', '选进今日'));
      btn.type = 'button';
      btn.disabled = state.busyIds.has(item.id);
      btn.setAttribute('data-chunk-pick', item.id);
      btn.addEventListener('click', () => {
        const warn = focusInfo.activeCount >= LearnModel.CHUNK_DAILY_GOAL
          ? t('chunk_focus_soft_limit', '今日已选 {n} 条，贪多容易复习崩溃，建议先吃透再加。')
            .replace('{n}', String(focusInfo.activeCount + 1))
          : '';
        mutateChunk(item, { focus: true, focusDay: state.today }, warn);
      });

      row.append(copy, btn);
      list.append(row);
    }
    panel.append(list);
    return panel;
  }

  function renderFocusStudio(focusInfo, summary) {
    const active = focusInfo.active;
    if (!active.length) {
      const empty = el('section', 'chunk-panel');
      empty.append(
        el('h2', 'chunk-h2', t('chunk_focus_empty_title', '今天还没挑语块')),
        el('p', 'chunk-hint', t('chunk_focus_empty_body', '每天只挑 2–3 句地道表达，归入场景、绑住画面并造 3 个自己的句子，比狂背几十张卡更有效。'))
      );
      return empty;
    }

    const selected = active.find((it) => it.id === state.selectedId) || active[0];
    if (state.selectedId !== selected.id) {
      if (state.recScope === 'card' && state.recItemId !== selected.id) cancelRecording();
      if (state.cardRecItemId && state.cardRecItemId !== selected.id) clearCardRec();
      if (state.asrItemId && state.asrItemId !== selected.id) stopLocalAsr();
    }
    state.selectedId = selected.id;
    loadCachedNote(selected.id);

    const draft = getDraft(selected);
    const busy = state.busyIds.has(selected.id);

    const grid = el('div', 'chunk-today-grid');

    // Left: focused card workbench
    const card = el('section', 'chunk-panel chunk-studio');
    card.id = 'chunk-studio-card';

    const metaRow = el('div', 'chunk-row-between');
    const chips = el('div', 'chunk-chips');
    if (selected.lang && selected.lang !== 'und') {
      chips.append(el('span', 'chunk-badge chunk-badge-sage', String(selected.lang).toUpperCase()));
    }
    chips.append(el('span', 'chunk-badge chunk-badge-accent', t('chunk_focus_badge', '今日精选')));
    const src = sourceCaption(selected);
    if (src) chips.append(el('span', 'chunk-meta', src));

    const rmBtn = el('button', 'chunk-btn', t('chunk_focus_remove', '移出今日'));
    rmBtn.type = 'button';
    rmBtn.disabled = busy;
    rmBtn.setAttribute('data-chunk-unfocus', selected.id);
    rmBtn.addEventListener('click', () => {
      mutateChunk(selected, { focus: false, focusDay: '' }, '');
    });
    metaRow.append(chips, rmBtn);

    card.append(metaRow);
    card.append(buildOrigBlock(selected));
    if (selected.tr) card.append(el('p', 'chunk-tr', selected.tr));

    const actRow = buildActionRow(selected);
    if (actRow.children.length) card.append(actRow);

    // §9.11.3 (BEL-480): BYOK 4-category Chunk notes (capability-gated)
    const notesBlock = buildChunkNotesSection(selected);
    if (notesBlock) card.append(notesBlock);

    // Scene + trigger cue + 3 personal examples + local micro-output editor
    const editor = el('div', 'chunk-editor');

    // Scene selector
    const sceneField = el('div', 'chunk-field');
    const sceneLbl = el('label', 'chunk-label', t('chunk_scene_label', '场景归类'));
    sceneLbl.htmlFor = 'chunk-scene-select';
    const sceneSel = el('select', 'chunk-input');
    sceneSel.id = 'chunk-scene-select';
    const optNone = el('option', '', t('chunk_scene_unassigned', '未分类'));
    optNone.value = '';
    sceneSel.append(optNone);
    for (const sc of LearnModel.CHUNK_SCENES) {
      const o = el('option', '', sceneLabel(sc));
      o.value = sc;
      sceneSel.append(o);
    }
    for (const csc of summary.customScenes) {
      const o = el('option', '', sceneLabel(csc));
      o.value = csc;
      sceneSel.append(o);
    }
    if (draft.scene && draft.scene.startsWith('custom:') && !summary.customScenes.includes(draft.scene)) {
      const o = el('option', '', sceneLabel(draft.scene));
      o.value = draft.scene;
      sceneSel.append(o);
    }
    sceneSel.value = draft.scene || '';
    sceneSel.addEventListener('change', () => setDraftField(selected, { scene: sceneSel.value || '' }));

    const customRow = el('div', 'chunk-custom-row');
    const customInp = el('input', 'chunk-input');
    customInp.type = 'text';
    customInp.maxLength = LearnModel.CHUNK_MAX_CUSTOM_SCENE;
    customInp.placeholder = t('chunk_scene_custom_placeholder', '自定义场景名（回车添加）');
    const customBtn = el('button', 'chunk-btn', t('chunk_scene_custom_add', '添加场景'));
    customBtn.type = 'button';
    customBtn.disabled = busy;
    const applyCustomScene = () => {
      const raw = LearnModel.normText(customInp.value || '');
      if (!raw) return;
      const sc = LearnModel.normalizeScene('custom:' + raw);
      if (!sc) return;
      customInp.value = '';
      mutateChunk(selected, { scene: sc });
    };
    customBtn.addEventListener('click', applyCustomScene);
    customInp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); applyCustomScene(); }
    });
    customRow.append(customInp, customBtn);

    sceneField.append(sceneLbl, sceneSel, customRow);
    editor.append(sceneField);

    // Trigger cue
    const cueField = el('div', 'chunk-field');
    const cueLbl = el('label', 'chunk-label', t('chunk_cue_label', '触发画面（什么瞬间你会脱口而出？）'));
    cueLbl.htmlFor = 'chunk-cue-input';
    const cueInp = el('input', 'chunk-input');
    cueInp.id = 'chunk-cue-input';
    cueInp.type = 'text';
    cueInp.maxLength = LearnModel.CHUNK_MAX_CUE;
    cueInp.value = draft.cue || '';
    cueInp.placeholder = t('chunk_cue_placeholder', '例：开会解释延期时 / 打喷嚏找纸巾时');
    cueInp.addEventListener('input', () => setDraftField(selected, { cue: cueInp.value }));
    cueField.append(cueLbl, cueInp);
    editor.append(cueField);

    // 3 personal examples ("换词套娃")
    const exField = el('div', 'chunk-field');
    exField.append(el('span', 'chunk-label', t('chunk_examples_label', '换词套娃 · 自己造 3 句')));
    const exInputs = [];
    const curEx = Array.isArray(draft.examples) ? draft.examples : ['', '', ''];
    for (let i = 0; i < 3; i++) {
      const exRow = el('div', 'chunk-ex-row');
      exRow.append(el('span', 'chunk-ex-num', String(i + 1)));
      const inp = el('input', 'chunk-input');
      inp.type = 'text';
      inp.maxLength = LearnModel.CHUNK_MAX_EXAMPLE_LEN;
      inp.value = curEx[i] || '';
      inp.placeholder = t('chunk_example_placeholder', '换个主语或生活场景，写一句自己的表达…');
      inp.setAttribute('data-chunk-ex', String(i));
      inp.addEventListener('input', () => {
        const nextEx = exInputs.map((x) => x.value || '');
        setDraftField(selected, { examples: nextEx });
      });
      exInputs.push(inp);
      exRow.append(inp);
      exField.append(exRow);
    }
    editor.append(exField);

    // §9.11.4 (BEL-480 D4): Local-first micro-output controls (zero API required)
    if (state.micReady || state.localAsrReady) {
      const micBar = el('div', 'chunk-mic-bar');
      micBar.id = 'chunk-mic-bar';
      const micRow = el('div', 'chunk-actions');

      if (state.micReady && onStartMic) {
        const recOn = state.recScope === 'card' && state.recItemId === selected.id;
        const micBtn = el(
          'button',
          'chunk-btn' + (recOn ? ' chunk-btn-accent-on' : ''),
          recOn ? t('chunk_mic_stop', '⏹ 停止录音') : t('chunk_mic_start', '🎙 录音试说')
        );
        micBtn.type = 'button';
        micBtn.id = 'chunk-mic-btn';
        micBtn.addEventListener('click', () => toggleMicRecording('card', selected.id));
        micRow.append(micBtn);

        if (recOn) {
          const timer = el('span', 'chunk-badge chunk-badge-accent', fmtSec(state.recSec));
          timer.id = 'chunk-mic-timer';
          micRow.append(timer);
        } else if (state.cardRecUrl && state.cardRecItemId === selected.id) {
          const playing = state.recPlayingScope === 'card';
          const playRec = el(
            'button',
            'chunk-btn chunk-btn-sage',
            playing ? t('chunk_mic_playing', '⏹ 停止回放') : t('chunk_mic_play', '▶ 回放我的录音')
          );
          playRec.type = 'button';
          playRec.id = 'chunk-mic-play';
          playRec.addEventListener('click', () => playRecUrl('card', state.cardRecUrl));
          const clrRec = el('button', 'chunk-btn', t('chunk_mic_clear', '清除录音'));
          clrRec.type = 'button';
          clrRec.id = 'chunk-mic-clear';
          clrRec.addEventListener('click', () => { clearCardRec(); render(); });
          micRow.append(playRec, clrRec);
        }
      }

      if (state.localAsrReady && onStartLocalAsr) {
        const asrOn = state.asrItemId === selected.id && !!state.asrHandle;
        const asrBtn = el(
          'button',
          'chunk-btn' + (asrOn ? ' chunk-btn-accent-on' : ' chunk-btn-sage'),
          asrOn ? t('chunk_asr_stop', '⏹ 结束离线转写') : t('chunk_asr_start', '🗣️ 离线转写填入')
        );
        asrBtn.type = 'button';
        asrBtn.id = 'chunk-asr-btn';
        asrBtn.addEventListener('click', () => toggleLocalAsr(selected));
        micRow.append(asrBtn);
      }

      micBar.append(micRow);
      if (state.asrItemId === selected.id && state.asrHandle) {
        const live = el('p', 'chunk-meta', state.asrPartial || t('chunk_asr_listening', '正在本机离线听写…'));
        live.id = 'chunk-asr-live';
        micBar.append(live);
      }
      micBar.append(el('p', 'chunk-meta', t('chunk_mic_privacy', '录音仅在当前内存回放，不保存、不上传、不同步')));
      if (state.recErr) micBar.append(el('p', 'chunk-err', state.recErr));
      if (state.asrErr) micBar.append(el('p', 'chunk-err', state.asrErr));
      editor.append(micBar);
    }

    // Save + Optional BYOK naturalness feedback row
    const saveRow = el('div', 'chunk-row-between');
    const saveActs = el('div', 'chunk-actions');
    const saveBtn = el('button', 'chunk-btn chunk-btn-primary', t('chunk_save_btn', '保存笔记'));
    saveBtn.type = 'button';
    saveBtn.id = 'chunk-save-btn';
    saveBtn.disabled = busy;
    saveBtn.addEventListener('click', () => {
      const examples = exInputs.map((x) => LearnModel.normText(x.value || '')).filter(Boolean);
      mutateChunk(selected, {
        scene: sceneSel.value || '',
        cue: cueInp.value || '',
        examples,
      });
    });
    saveActs.append(saveBtn);

    if (state.notesCapable && onReviewExamples) {
      const fb = state.feedbackMap.get(selected.id) || { busy: false, text: '', err: '' };
      const checkBtn = el(
        'button',
        'chunk-btn chunk-btn-sage',
        fb.busy ? t('chunk_ex_checking', '检查中…') : t('chunk_ex_check', '检查造句地道度（1 次调用）')
      );
      checkBtn.type = 'button';
      checkBtn.id = 'chunk-ex-check';
      checkBtn.disabled = fb.busy;
      checkBtn.addEventListener('click', () => runExampleFeedback(selected));
      saveActs.append(checkBtn);
    }

    const saveStatus = el('span', 'chunk-meta',
      state.savedIds.has(selected.id) ? t('chunk_saved', '已保存') : '');
    saveStatus.id = 'chunk-save-status';
    saveRow.append(saveActs, saveStatus);
    editor.append(saveRow);

    const fb = state.feedbackMap.get(selected.id);
    if (fb && (fb.text || fb.err)) {
      const fbBox = el('div', fb.err ? 'chunk-err' : 'chunk-feedback', fb.err || fb.text);
      fbBox.id = 'chunk-ex-feedback';
      editor.append(fbBox);
    }

    card.append(editor);

    // Right: focused queue (anti-burnout — shows only focused cards)
    const aside = el('aside', 'chunk-panel chunk-queue');
    aside.append(el('h2', 'chunk-h2', t('chunk_queue_title', '今日精选队列')));
    const qList = el('div', 'chunk-queue-list');
    active.forEach((it, idx) => {
      const qBtn = el('button', 'chunk-q-item' + (it.id === selected.id ? ' active' : ''));
      qBtn.type = 'button';
      qBtn.setAttribute('data-chunk-select', it.id);
      const qHead = el('div', 'chunk-row-between');
      qHead.append(
        el('strong', '', String(idx + 1) + '/' + String(active.length) + ' · ' + sceneLabel(it.chunk && it.chunk.scene)),
        it.lang && it.lang !== 'und' ? el('span', 'chunk-badge chunk-badge-sage', String(it.lang).toUpperCase()) : el('span', '')
      );
      qBtn.append(qHead);
      qBtn.append(el('div', 'chunk-q-orig', it.text || ''));
      if (it.tr) qBtn.append(el('div', 'chunk-q-tr', it.tr));
      qBtn.addEventListener('click', () => {
        stopLoop();
        state.selectedId = it.id;
        render();
      });
      qList.append(qBtn);
    });
    aside.append(qList);

    grid.append(card, aside);
    return grid;
  }

  function renderScenesView(focusInfo, summary) {
    const wrap = el('div', 'chunk-scenes-wrap');

    // Scene chips bar
    const chipBar = el('div', 'chunk-chips');
    const sceneIds = ['all', ...LearnModel.CHUNK_SCENES, ...summary.customScenes];
    if (summary.byScene.unassigned) sceneIds.push('unassigned');

    for (const sc of sceneIds) {
      const count = sc === 'all' ? summary.total : (summary.byScene[sc] || 0);
      if (sc !== 'all' && !count && state.activeScene !== sc) continue;
      const b = el(
        'button',
        'chunk-scene-chip' + (state.activeScene === sc ? ' active' : ''),
        sceneLabel(sc) + ' (' + count + ')'
      );
      b.type = 'button';
      b.setAttribute('data-scene-chip', sc);
      b.addEventListener('click', () => { state.activeScene = sc; render(); });
      chipBar.append(b);
    }
    wrap.append(chipBar);

    // §9.11.5 (BEL-479): App-only Podcast Radio bar for current scene / focus chunks
    if (state.podcastReady && onStartPodcast && summary.total > 0) {
      const radioBar = el('div', 'chunk-radio-bar');
      radioBar.id = 'chunk-radio-bar';
      const radioText = el('div', 'chunk-radio-copy');
      radioText.append(
        el('strong', '', t('chunk_radio_title', '语块播客电台')),
        el('span', 'chunk-meta', t('chunk_radio_hint', '按本场景锁屏连播（原句 → 译文 → 解析，不写复习进度）'))
      );
      const radioBtn = el('button', 'chunk-btn chunk-btn-primary', t('chunk_radio_play', '连播本场景'));
      radioBtn.type = 'button';
      radioBtn.id = 'chunk-radio-play';
      radioBtn.addEventListener('click', () => {
        stopLoop();
        const src = state.activeScene === 'all' ? 'scene:all' : 'scene:' + state.activeScene;
        onStartPodcast({ source: src, rate: state.rate });
      });
      radioBar.append(radioText, radioBtn);
      wrap.append(radioBar);
    }

    const list = state.items
      .filter((it) => LearnModel.hasChunkContent(it))
      .filter((it) => {
        if (state.activeScene === 'all') return true;
        const sc = LearnModel.normalizeScene(it.chunk && it.chunk.scene) || 'unassigned';
        return sc === state.activeScene;
      })
      .sort((a, b) => ((b.chunk && b.chunk.updatedAt) || 0) - ((a.chunk && a.chunk.updatedAt) || 0));

    if (!list.length) {
      const emp = el('section', 'chunk-panel');
      emp.append(el('p', 'chunk-hint', t('chunk_scenes_empty', '这个场景还没有语块。先去「今日精练」把句卡归入场景吧。')));
      wrap.append(emp);
      return wrap;
    }

    const grid = el('div', 'chunk-scenes-grid');
    for (const it of list) {
      const ch = it.chunk || {};
      const card = el('article', 'chunk-panel chunk-scene-card');
      const head = el('div', 'chunk-row-between');
      const tags = el('div', 'chunk-chips');
      if (it.lang && it.lang !== 'und') tags.append(el('span', 'chunk-badge chunk-badge-sage', String(it.lang).toUpperCase()));
      tags.append(el('span', 'chunk-badge', sceneLabel(ch.scene)));
      if (ch.focus) tags.append(el('span', 'chunk-badge chunk-badge-accent', t('chunk_focus_badge', '今日精选')));

      const focBtn = el('button', 'chunk-btn' + (ch.focus ? ' chunk-btn-accent-on' : ''),
        ch.focus ? t('chunk_focus_remove', '移出今日') : t('chunk_focus_add', '选进今日'));
      focBtn.type = 'button';
      focBtn.disabled = state.busyIds.has(it.id);
      focBtn.addEventListener('click', () => {
        mutateChunk(it, { focus: !ch.focus, focusDay: !ch.focus ? state.today : '' });
      });
      head.append(tags, focBtn);
      card.append(head);

      card.append(buildOrigBlock(it));
      if (it.tr) card.append(el('p', 'chunk-tr', it.tr));
      if (ch.cue) card.append(el('div', 'chunk-meta', ch.cue));

      const foot = el('div', 'chunk-row-between');
      const act = buildActionRow(it);
      const goBtn = el('button', 'chunk-btn', t('chunk_practice_btn', '去精练'));
      goBtn.type = 'button';
      goBtn.addEventListener('click', () => {
        state.selectedId = it.id;
        state.subview = 'today';
        if (!ch.focus) {
          mutateChunk(it, { focus: true, focusDay: state.today });
        } else {
          render();
        }
      });
      foot.append(act, goBtn);
      card.append(foot);

      grid.append(card);
    }
    wrap.append(grid);
    return wrap;
  }

  function renderMonologueWall() {
    const panel = el('section', 'chunk-panel chunk-wall-panel');
    panel.id = 'chunk-wall-panel';

    const pool = LearnModel.chunkMonologuePool(state.items, Date.now(), 28, 20);
    const checkedCount = pool.filter((it) => state.wallChecked.has(it.id)).length;

    const head = el('div', 'chunk-row-between');
    head.append(
      el('h2', 'chunk-h2', t('chunk_wall_title', '4 周自由串联 · 1 分钟独白提示墙')),
      el('span', 'chunk-badge chunk-badge-sage',
        t('chunk_wall_checked', '已串联 {n} 个语块').replace('{n}', String(checkedCount)))
    );
    panel.append(head);
    panel.append(el('p', 'chunk-hint',
      t('chunk_wall_hint', '不用背诵：挑 3–5 个提示语块，按生活话题录一段 1 分钟自由独白，说到哪个点亮哪个。')));

    // Local-only 1-minute monologue recorder (D4)
    if (state.micReady && onStartMic) {
      const recBar = el('div', 'chunk-mic-bar');
      const row = el('div', 'chunk-actions');
      const recOn = state.recScope === 'wall';
      const recBtn = el(
        'button',
        'chunk-btn ' + (recOn ? 'chunk-btn-accent-on' : 'chunk-btn-primary'),
        recOn ? t('chunk_wall_rec_stop', '⏹ 结束独白') : t('chunk_wall_rec_start', '🎙 录 1 分钟独白')
      );
      recBtn.type = 'button';
      recBtn.id = 'chunk-wall-rec';
      recBtn.addEventListener('click', () => toggleMicRecording('wall', ''));
      row.append(recBtn);

      if (recOn) {
        const timer = el('span', 'chunk-badge chunk-badge-accent', fmtSec(state.recSec) + ' / 1:00');
        timer.id = 'chunk-wall-timer';
        row.append(timer);
      } else if (state.wallRecUrl) {
        const playing = state.recPlayingScope === 'wall';
        const playBtn = el(
          'button',
          'chunk-btn chunk-btn-sage',
          playing ? t('chunk_mic_playing', '⏹ 停止回放') : t('chunk_wall_rec_play', '▶ 回放独白')
        );
        playBtn.type = 'button';
        playBtn.id = 'chunk-wall-play';
        playBtn.addEventListener('click', () => playRecUrl('wall', state.wallRecUrl));
        const clrBtn = el('button', 'chunk-btn', t('chunk_mic_clear', '清除录音'));
        clrBtn.type = 'button';
        clrBtn.id = 'chunk-wall-clear';
        clrBtn.addEventListener('click', () => { clearWallRec(); render(); });
        row.append(playBtn, clrBtn);
      }
      recBar.append(row);
      recBar.append(el('p', 'chunk-meta', t('chunk_mic_privacy', '录音仅在当前内存回放，不保存、不上传、不同步')));
      if (state.recErr) recBar.append(el('p', 'chunk-err', state.recErr));
      panel.append(recBar);
    }

    if (!pool.length) {
      panel.append(el('p', 'chunk-hint',
        t('chunk_wall_empty', '最近 4 周还没有归类的语块。先在「今日精练」挑选并标注几句语块，独白墙会自动汇总。')));
      return panel;
    }

    const wallGrid = el('div', 'chunk-wall-grid');
    for (const it of pool) {
      const ch = it.chunk || {};
      const on = state.wallChecked.has(it.id);
      const chip = el('button', 'chunk-wall-chip' + (on ? ' active' : ''));
      chip.type = 'button';
      chip.setAttribute('data-wall-chip', it.id);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');

      const top = el('div', 'chunk-row-between');
      top.append(
        el('span', 'chunk-badge', sceneLabel(ch.scene)),
        el('span', 'chunk-meta', on ? '✓' : '')
      );
      chip.append(top);
      if (state.maskForeign) {
        chip.append(el('div', 'chunk-q-orig', it.tr || it.text || ''));
        if (ch.cue) chip.append(el('div', 'chunk-q-tr', ch.cue));
      } else {
        chip.append(el('div', 'chunk-q-orig', it.text || ''));
        if (it.tr) chip.append(el('div', 'chunk-q-tr', it.tr));
        if (ch.cue) chip.append(el('div', 'chunk-meta', ch.cue));
      }
      chip.addEventListener('click', () => {
        if (state.wallChecked.has(it.id)) state.wallChecked.delete(it.id);
        else state.wallChecked.add(it.id);
        render();
      });
      wallGrid.append(chip);
    }
    panel.append(wallGrid);
    return panel;
  }

  function render() {
    if (!root) return;
    root.textContent = '';
    const focusInfo = LearnModel.chunkFocusItems(state.items, state.today);
    const summary = LearnModel.chunkSceneSummary(state.items);

    root.append(renderTopControls(focusInfo, summary));

    if (state.notice) {
      const banner = el('div', 'chunk-notice', state.notice);
      banner.id = 'chunk-notice';
      root.append(banner);
    }

    if (state.subview === 'wall') {
      root.append(renderMonologueWall());
    } else if (state.subview === 'today') {
      const picker = renderPicker(focusInfo);
      if (picker) root.append(picker);
      root.append(renderFocusStudio(focusInfo, summary));
    } else {
      root.append(renderScenesView(focusInfo, summary));
    }
  }

  function update(next) {
    if (next) {
      if (Array.isArray(next.items)) state.items = next.items;
      if (next.sources instanceof Map) state.sources = next.sources;
      if (typeof next.today === 'string') state.today = next.today;
      if (typeof next.ttsReady === 'boolean') state.ttsReady = next.ttsReady;
      if (typeof next.podcastReady === 'boolean') state.podcastReady = next.podcastReady;
      if (typeof next.notesCapable === 'boolean') state.notesCapable = next.notesCapable;
      if (typeof next.micReady === 'boolean') state.micReady = next.micReady;
      if (typeof next.localAsrReady === 'boolean') state.localAsrReady = next.localAsrReady;
    }
    render();
  }

  return { update, render, showNotice, stopLoop, cleanup };
}
