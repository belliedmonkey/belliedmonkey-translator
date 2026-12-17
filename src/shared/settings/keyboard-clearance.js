// src/shared/settings/keyboard-clearance.js — 移动软键盘 / iOS 悬浮工具栏避让（BEL-380）。
//
// 纯规则 + DOM 挂载两层：
//   · ACTION_FOR_INPUT / effectiveKeyboardViewport / computeKeyboardScrollDelta — 纯函数，可单测。
//   · attachKeyboardClearance(rootEl, win) — 监听 focusin / focusout / visualViewport.resize，
//     在软键盘弹出或窄屏触控聚焦引擎字段时：
//       1. 给设置根容器置位 data-kb-open="1" 与 --kb-pad，提供可滚底部缓冲；
//       2. 计算最小纵向滚动量，让当前聚焦输入框及其伴随的「测试连接 / 一键配好」按钮
//          一起停在键盘与 iOS 浮动工具栏（^ v ✓）上方，不被遮挡，也不把输入框顶出顶栏安全区；
//       3. 失焦延迟 250ms 后复位（防止直接点「测试连接」时 blur 先收缩布局吞掉 click）。
//   · 桌面指针设备（Mac / 桌面扩展）与带实体键盘的宽屏 iPad（kbHeight < 100 且宽屏）零操作，
//     绝不产生多余跳动。

export const ACTION_FOR_INPUT = {
  'notes-api-key': 'btn-test-notes',
  'notes-base-url': 'btn-test-notes',
  'notes-model': 'btn-test-notes',
  'api-key': 'btn-test-provider',
  'api-base-url': 'btn-test-provider',
  'api-model': 'btn-test-provider',
  'explain-api-key': 'btn-test-explain',
  'explain-base-url': 'btn-test-explain',
  'explain-model': 'btn-test-explain',
  'tts-api-key': 'btn-tts-test',
  'tts-base-url': 'btn-tts-test',
  'tts-model': 'btn-tts-test',
  'stt-api-key': 'btn-test-stt',
  'stt-base-url': 'btn-test-stt',
  'stt-model': 'btn-test-stt',
  'qs-key': 'qs-apply',
  'qs-base': 'qs-apply',
};

export function actionIdForInput(inputId) {
  if (!inputId || typeof inputId !== 'string') return '';
  return ACTION_FOR_INPUT[inputId] || '';
}

// 计算当前可用视口底边（纯函数）：
//   1. visualViewport 已显著收缩（kbHeight >= 100）→ 以 visualViewport.height 为准，留 24px 缓冲。
//   2. 窄屏触控（<720px 且 pointer:coarse）聚焦引擎输入框但 visualViewport 尚未收缩
//      （例如 iOS 键盘动画首帧或浮动 ^ v ✓ 工具栏先出现）→ 按屏幕上半区 52% 避让、留 24px 缓冲。
//   3. 其余（桌面 Mac / 外接键盘宽屏 iPad）→ active: false，零操作。
//   注：iOS 27 WKWebView 在 scale === 1 时会把 window.scrollY 漏进 visualViewport.offsetTop，
//   但 getBoundingClientRect() 始终以屏幕可见顶边 0 为基准；仅双指放大（visualScale > 1.01）
//   时 offsetTop 才代表视口内偏移，未放大时 viewportTop 恒为 0，避免 vv.resize 触发反向回滚。
export function effectiveKeyboardViewport({
  innerHeight = 0,
  visualTop = 0,
  visualHeight = 0,
  visualScale = 1,
  baselineHeight = 0,
  isNarrowTouch = false,
} = {}) {
  const ih = Math.max(0, Number(innerHeight) || 0);
  const vh = Math.max(0, Number(visualHeight) || ih);
  const base = Math.max(ih, Number(baselineHeight) || ih);
  const scale = Number(visualScale) || 1;
  const vt = scale > 1.01 ? Math.max(0, Number(visualTop) || 0) : 0;
  const kbHeight = Math.max(0, base - vh);

  if (kbHeight >= 100) {
    return {
      active: true,
      kbHeight,
      padPx: Math.round(kbHeight + 84),
      viewportTop: vt,
      viewportHeight: vh,
      bottomMargin: 24,
    };
  }
  if (isNarrowTouch && ih > 0) {
    const estKb = Math.round(ih * 0.48);
    return {
      active: true,
      kbHeight: estKb,
      padPx: Math.round(estKb + 48),
      viewportTop: vt,
      viewportHeight: Math.round(ih * 0.52),
      bottomMargin: 24,
    };
  }
  return {
    active: false,
    kbHeight: 0,
    padPx: 0,
    viewportTop: vt,
    viewportHeight: vh,
    bottomMargin: 0,
  };
}

// 计算把 focused 输入框 + 伴随测试按钮一起送进可见区的最小纵向 scrollBy 增量（纯函数）。
// 返回 0 表示已在安全区，不抖动；正值向下滚（把元素向上托起），负值向上滚。
export function computeKeyboardScrollDelta({
  inputRect,
  actionRect = null,
  viewportTop = 0,
  viewportHeight = 0,
  topMargin = 64,
  bottomMargin = 56,
} = {}) {
  if (!inputRect || !viewportHeight || viewportHeight <= 0) return 0;
  const safeTop = viewportTop + topMargin;
  const safeBottom = viewportTop + viewportHeight - bottomMargin;
  const usable = safeBottom - safeTop;
  if (usable <= 40) return 0;

  if (actionRect && actionRect.height > 0 && actionRect.bottom >= inputRect.top) {
    const groupTop = Math.min(inputRect.top, actionRect.top);
    const groupBottom = Math.max(inputRect.bottom, actionRect.bottom);
    const groupHeight = groupBottom - groupTop;
    if (groupHeight <= usable) {
      let delta = 0;
      if (groupBottom > safeBottom) {
        delta = groupBottom - safeBottom;
      } else if (groupTop < safeTop) {
        delta = groupTop - safeTop;
      }
      if (inputRect.top - delta < safeTop) {
        delta = inputRect.top - safeTop;
      }
      return Math.abs(delta) > 2 ? Math.round(delta) : 0;
    }
  }

  let delta = 0;
  if (inputRect.bottom > safeBottom) {
    delta = inputRect.bottom - safeBottom;
  } else if (inputRect.top < safeTop) {
    delta = inputRect.top - safeTop;
  }
  return Math.abs(delta) > 2 ? Math.round(delta) : 0;
}

function isNarrowTouchEnv(win) {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const target = (win && typeof win.matchMedia === 'function') ? win : window;
      return !!(target.matchMedia('(max-width: 719.98px) and (pointer: coarse)').matches);
    }
    return false;
  } catch (_) {
    return false;
  }
}

function isEditableField(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag !== 'INPUT') return false;
  const tp = String(el.type || 'text').toLowerCase();
  return tp !== 'checkbox' && tp !== 'radio' && tp !== 'range' && tp !== 'button' && tp !== 'submit' && tp !== 'hidden';
}

export function attachKeyboardClearance(rootEl, win) {
  if (!rootEl || !win) return () => {};
  const doc = rootEl.ownerDocument || win.document;
  const vv = win.visualViewport || null;
  let baselineHeight = Math.max(Number(win.innerHeight) || 0, Number(vv && vv.height) || 0);
  let activeInput = null;
  let settleTimers = [];
  let clearTimer = null;

  const cancelSettle = () => {
    for (const id of settleTimers) clearTimeout(id);
    settleTimers = [];
  };

  const resetPadding = () => {
    try {
      delete rootEl.dataset.kbOpen;
      rootEl.style.removeProperty('--kb-pad');
    } catch (_) {}
  };

  const applyClearance = () => {
    if (!activeInput || !doc || doc.activeElement !== activeInput || !rootEl.contains(activeInput)) return;
    const ih = Number(win.innerHeight) || 0;
    const vh = Number(vv && vv.height) || ih;
    const vt = Number(vv && vv.offsetTop) || 0;
    const vs = Number(vv && vv.scale) || 1;
    if (vh > baselineHeight) baselineHeight = vh;
    if (ih > baselineHeight) baselineHeight = ih;

    const eff = effectiveKeyboardViewport({
      innerHeight: ih,
      visualTop: vt,
      visualHeight: vh,
      visualScale: vs,
      baselineHeight,
      isNarrowTouch: isNarrowTouchEnv(win),
    });

    if (!eff.active) {
      resetPadding();
      return;
    }

    try {
      rootEl.dataset.kbOpen = '1';
      rootEl.style.setProperty('--kb-pad', eff.padPx + 'px');
    } catch (_) {}

    const inputRect = activeInput.getBoundingClientRect ? activeInput.getBoundingClientRect() : null;
    if (!inputRect || !inputRect.height) return;

    const actId = actionIdForInput(activeInput.id);
    const actEl = actId && doc.getElementById ? doc.getElementById(actId) : null;
    let actionRect = null;
    if (actEl && !actEl.hidden && actEl.getBoundingClientRect) {
      const r = actEl.getBoundingClientRect();
      if (r && r.height > 0 && r.width > 0) actionRect = r;
    }

    const delta = computeKeyboardScrollDelta({
      inputRect,
      actionRect,
      viewportTop: eff.viewportTop,
      viewportHeight: eff.viewportHeight,
      topMargin: 64,
      bottomMargin: eff.bottomMargin,
    });
    if (delta !== 0 && typeof win.scrollBy === 'function') {
      try { win.scrollBy(0, delta); } catch (_) {}
    }
  };

  const scheduleSettle = () => {
    cancelSettle();
    applyClearance();
    // 兼容 iOS 27 WKWebView 软键盘动画与原生 scrollRectToVisible（实测落在 ~350–420ms），
    // 在原生回滚落定后再补一次校准；不监听 vv.scroll 避免回环。
    settleTimers.push(setTimeout(applyClearance, 160));
    settleTimers.push(setTimeout(applyClearance, 360));
    settleTimers.push(setTimeout(applyClearance, 550));
  };

  const onFocusIn = (e) => {
    const target = e && e.target;
    if (!isEditableField(target)) return;
    if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
    activeInput = target;
    scheduleSettle();
  };

  const onFocusOut = () => {
    cancelSettle();
    if (clearTimer) clearTimeout(clearTimer);
    // 延后 250ms 释放底部缓冲：避免用户聚焦输入框时直接点「测试连接」，blur 先把按钮移走导致点击落空。
    clearTimer = setTimeout(() => {
      clearTimer = null;
      const ae = doc && doc.activeElement;
      if (ae && rootEl.contains(ae) && isEditableField(ae)) {
        activeInput = ae;
        return;
      }
      activeInput = null;
      resetPadding();
    }, 250);
  };

  let resizeTimer = null;
  const onViewportResize = () => {
    const ih = Number(win.innerHeight) || 0;
    const vh = Number(vv && vv.height) || ih;
    if (vh > baselineHeight) baselineHeight = vh;
    if (!activeInput || (doc && doc.activeElement !== activeInput)) {
      if (!clearTimer && baselineHeight - vh < 100) resetPadding();
      return;
    }
    applyClearance();
    // iOS WKWebView 在 visualViewport.resize 之后 ~100–150ms 才会落定原生 scrollRectToVisible，补一拍收尾。
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { resizeTimer = null; applyClearance(); }, 180);
  };

  rootEl.addEventListener('focusin', onFocusIn);
  rootEl.addEventListener('focusout', onFocusOut);
  if (vv && typeof vv.addEventListener === 'function') {
    vv.addEventListener('resize', onViewportResize);
  }

  return () => {
    cancelSettle();
    if (resizeTimer) { clearTimeout(resizeTimer); resizeTimer = null; }
    if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
    rootEl.removeEventListener('focusin', onFocusIn);
    rootEl.removeEventListener('focusout', onFocusOut);
    if (vv && typeof vv.removeEventListener === 'function') {
      vv.removeEventListener('resize', onViewportResize);
    }
    resetPadding();
  };
}

export default {
  ACTION_FOR_INPUT,
  actionIdForInput,
  effectiveKeyboardViewport,
  computeKeyboardScrollDelta,
  attachKeyboardClearance,
};
