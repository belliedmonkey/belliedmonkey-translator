// src/shared/modal-inert.js — shared non-modal-attribute sibling inertion for overlays.
//
// In WKWebView (macOS & iOS), `aria-modal="true"` inside a container collapses the
// ancestor Accessibility Tree instead of scoping it. All modal overlays across
// App and Extension must mark background ancestors' siblings `inert = true` via
// `acquireModalInert(overlayEl)` rather than setting `aria-modal="true"`.

function findFocusable(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  try {
    return Array.from(root.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((el) => !el.hidden && !(el.closest && el.closest('[hidden]')));
  } catch (_) {
    return [];
  }
}

export function acquireModalInert(overlayEl, opts) {
  const o = opts || {};
  const doc = o.document || (overlayEl && overlayEl.ownerDocument) || (typeof document !== 'undefined' ? document : null);
  const prevFocus = doc && doc.activeElement ? doc.activeElement : null;
  const inerted = [];

  // Walk from the overlay up to <body> so both body-mounted overlays (LearnDialog,
  // AgentFace, GrantReceipt) and nested section sheets (#app-listen-quota-sheet,
  // #packs-sheet) inert every non-overlay sibling tree cleanly.
  let cur = overlayEl;
  while (cur && cur.parentElement) {
    const parent = cur.parentElement;
    for (const ch of Array.from(parent.children || [])) {
      if (ch === cur || ch.inert) continue;
      try { ch.inert = true; inerted.push(ch); } catch (_) {}
    }
    if (doc && parent === doc.body) break;
    cur = parent;
  }

  let onKeyDown = null;
  const trapTarget = o.trapEl || overlayEl;
  if (o.trapTab && overlayEl && typeof overlayEl.addEventListener === 'function') {
    onKeyDown = (e) => {
      if (e.key === 'Escape' && typeof o.onEscape === 'function') {
        e.preventDefault();
        o.onEscape(e);
        return;
      }
      if (e.key !== 'Tab' || !trapTarget) return;
      const list = findFocusable(trapTarget);
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = doc && doc.activeElement;
      if (e.shiftKey && (active === first || !trapTarget.contains(active))) {
        e.preventDefault();
        try { last.focus(); } catch (_) {}
      } else if (!e.shiftKey && (active === last || !trapTarget.contains(active))) {
        e.preventDefault();
        try { first.focus(); } catch (_) {}
      }
    };
    overlayEl.addEventListener('keydown', onKeyDown);
  }

  let released = false;
  return function releaseModalInert() {
    if (released) return;
    released = true;
    if (onKeyDown && overlayEl && typeof overlayEl.removeEventListener === 'function') {
      try { overlayEl.removeEventListener('keydown', onKeyDown); } catch (_) {}
    }
    for (const ch of inerted) {
      try { ch.inert = false; } catch (_) {}
    }
    if (o.restoreFocus !== false && prevFocus && prevFocus !== overlayEl
      && prevFocus.isConnected !== false && !prevFocus.disabled
      && typeof prevFocus.focus === 'function') {
      try { prevFocus.focus(); } catch (_) {}
    }
  };
}

export default acquireModalInert;
