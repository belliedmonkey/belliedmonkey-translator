// src/shared/chunk-review.js — BEL-478 (M-01 · 2/5) Chunk（语块）学习法共享视图
// 供 App (#review-view) 与扩展复习页 (learn/review.html) 共用同一份字节。
// 约束：零 innerHTML（全部 createElement + textContent），零硬编码中文（全部经 t() 走 _locales），
// 所有 IO 按钮在途 disabled（UX-02），三形态单一断点 @media (min-width: 720px)。

export function createChunkView(opts) {
  const {
    root,
    t,
    onUpdateChunk,
    onPlayItem,
    onStopAudio,
    onOpenMedia,
    onStartPodcast,
  } = opts;

  const state = {
    items: [],
    sources: new Map(),
    today: '',
    ttsReady: false,
    podcastReady: false,
    subview: 'today',        // 'today' | 'scenes'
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
  };

  function stopLoop() {
    if (!state.loopingId) return;
    state.loopEpoch++;
    state.loopingId = '';
    if (onStopAudio) { try { onStopAudio(); } catch (_) {} }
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
    state.selectedId = selected.id;
    const ch = (selected && selected.chunk) || {};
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

    // Scene + trigger cue + 3 personal examples editor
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
    if (ch.scene && ch.scene.startsWith('custom:') && !summary.customScenes.includes(ch.scene)) {
      const o = el('option', '', sceneLabel(ch.scene));
      o.value = ch.scene;
      sceneSel.append(o);
    }
    sceneSel.value = ch.scene || '';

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
    cueInp.value = ch.cue || '';
    cueInp.placeholder = t('chunk_cue_placeholder', '例：开会解释延期时 / 打喷嚏找纸巾时');
    cueField.append(cueLbl, cueInp);
    editor.append(cueField);

    // 3 personal examples ("换词套娃")
    const exField = el('div', 'chunk-field');
    exField.append(el('span', 'chunk-label', t('chunk_examples_label', '换词套娃 · 自己造 3 句')));
    const exInputs = [];
    const curEx = Array.isArray(ch.examples) ? ch.examples : [];
    for (let i = 0; i < 3; i++) {
      const exRow = el('div', 'chunk-ex-row');
      exRow.append(el('span', 'chunk-ex-num', String(i + 1)));
      const inp = el('input', 'chunk-input');
      inp.type = 'text';
      inp.maxLength = LearnModel.CHUNK_MAX_EXAMPLE_LEN;
      inp.value = curEx[i] || '';
      inp.placeholder = t('chunk_example_placeholder', '换个主语或生活场景，写一句自己的表达…');
      inp.setAttribute('data-chunk-ex', String(i));
      exInputs.push(inp);
      exRow.append(inp);
      exField.append(exRow);
    }
    editor.append(exField);

    const saveRow = el('div', 'chunk-row-between');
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
    const saveStatus = el('span', 'chunk-meta',
      state.savedIds.has(selected.id) ? t('chunk_saved', '已保存') : '');
    saveStatus.id = 'chunk-save-status';
    saveRow.append(saveBtn, saveStatus);
    editor.append(saveRow);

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

    if (state.subview === 'today') {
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
    }
    render();
  }

  return { update, render, showNotice, stopLoop };
}
