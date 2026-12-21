// dom-processor.js — general DOM segmenter (DomSegmenter).
//
// Turns ANY rendered DOM (normal pages + YouTube title/description/comments) into
// translatable paragraph units, using only STANDARD HTML semantics — no per-site
// selectors. See docs/domain-design.md. Robustness (vs a naive textContent grab):
//   • computed-style visibility (getComputedStyle + size) — not just inline style
//   • visibility-aware DEEP text extraction — hidden / script / custom-element
//     subtrees never leak in (this is why reddit's inline `SML.load([[…]])` is
//     not translated)
//   • standard attributes (translate="no", .notranslate, contenteditable)
//   • text heuristics (URL / email / @ / # / pure-symbol / looksLikeCode)
//   • block/inline classification by computed `display` (custom elements classed
//     by CSS, not tag name)

var DOMProcessor = (() => {
  // Never translated, never descended into.
  const EXCLUDE_TAGS = new Set([
    'script', 'style', 'noscript', 'template', 'svg', 'path', 'math', 'mjx-container', 'canvas',
    'img', 'picture', 'source', 'video', 'audio', 'iframe', 'object', 'embed',
    'map', 'area', 'code', 'pre', 'kbd', 'samp', 'var', 'textarea', 'input',
    'select', 'option', 'button', 'meta', 'link', 'br', 'hr', 'slot'
  ]);

  // Rendered-math layers (KaTeX / MathJax) — never prose, even when page authors
  // omit translate="no" (BEL-431 / PROD-W2-01). Keeps domain-design §3 1A-1 intact:
  // aria-hidden="true" stays allowed outside rendered-math containers.
  const MATH_RENDER_CLASSES = [
    'katex-html', 'katex-mathml', 'katex-display',
    'MathJax', 'MathJax_Display', 'MathJax_CHTML', 'MJX_Assistive_MathML', 'mjx-chtml'
  ];
  const MATH_CONTAINER_SELECTOR = '.katex, .katex-display, .MathJax, .MathJax_Display, mjx-container';

  function isMathSubtree(el) {
    if (!(el instanceof Element)) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'math' || tag === 'mjx-container') return true;
    const cl = el.classList;
    if (cl) {
      for (let i = 0; i < MATH_RENDER_CLASSES.length; i++) {
        if (cl.contains(MATH_RENDER_CLASSES[i])) return true;
      }
    }
    if (el.getAttribute('aria-hidden') === 'true' && el.closest && el.closest(MATH_CONTAINER_SELECTOR)) {
      return true;
    }
    return false;
  }

  // Code-ish tags. They are in EXCLUDE_TAGS above — as a BLOCK they are a code
  // listing and stay excluded — but used INLINE inside a sentence they carry
  // sentence-critical content, and dropping them does not shorten the sentence,
  // it makes it wrong. See docs/domain-design.md §3 ("Inline code is KEPT
  // VERBATIM; block code is excluded"):
  //
  //   `Apps start from a hotkey (<kbd>Super + Return</kbd> for the terminal, …)`
  //   extracted as `Apps start from a hotkey ( for the terminal, …)`
  //   → 「应用通过热键启动（终端用热键，浏览器用热键…）」
  //
  // The engine did nothing wrong; it faithfully translated a sentence with holes.
  // `pre` is NOT in this set: a <pre> is a code listing whatever its display is.
  const CODEISH_TAGS = new Set(['code', 'kbd', 'samp', 'var']);

  // 行内的 code-ish 元素（进句子）与块级的（整段排除）。判据是**计算样式**，不是
  // 标签名：同一个 <code> 在段落里是行内、单独成块时是代码块。
  function isInlineCode(el) {
    if (!CODEISH_TAGS.has(el.tagName.toLowerCase())) return false;
    return !isBlock(el);      // display:inline / contents → 行内；其余都当块
  }

  // Phrasing (inline) tags — merged into a paragraph unit, never a block boundary.
  const INLINE_TAGS = new Set([
    'a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'data', 'dfn', 'em', 'i', 'mark',
    'q', 'rp', 'rt', 'ruby', 's', 'small', 'span', 'strong', 'sub', 'sup',
    'time', 'u', 'wbr', 'del', 'ins', 'label', 'font'
  ]);

  // Fast-path block tags (fallback when computed style is unavailable).
  const BLOCK_TAGS = new Set([
    'p', 'div', 'article', 'section', 'blockquote', 'li', 'td', 'th',
    'dd', 'dt', 'figcaption', 'summary', 'aside', 'main',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'address', 'legend', 'caption'
  ]);

  // Control roles only — NOT 'navigation' (a nav region can hold translatable
  // labels/links; SPAs like reddit also put content in nav/aside).
  const SKIP_ROLES = new Set(['button', 'menu', 'menuitem', 'menubar', 'tab', 'tablist', 'toolbar']);
  // Only the clearest non-content chrome (consent banners / captcha). We do NOT
  // skip nav/menu/ad/social classes — that wrongly dropped nav links (whose text
  // sits in an inline <span>) and the user wants broad coverage (ads already
  // translate). Controls are still handled by SKIP_ROLES + <button> exclusion.
  const SKIP_CLASS_PATTERNS = /\b(captcha|cookie-consent|cookie-banner|gdpr)\b/i;
  // Standard anti-bot verification widget containers (BEL-485, domain-design §3):
  // pruned as entire subtrees in isExcludedSubtree() so page translation never
  // descends into or mutates embedded human-verification widgets.
  const ANTIBOT_CLASS_PATTERNS = /\b(cf-turnstile|turnstile|h-captcha|g-recaptcha)\b/i;

  const TRANSLATION_CLASS = 'mt-translation';
  const PROCESSED_ATTR = 'data-mt-processed';
  const TRANSLATABLE_ATTR = 'data-mt-translatable';

  function computed(el) { try { return getComputedStyle(el); } catch (_) { return null; } }

  // Visible = not display:none / visibility:hidden / opacity:0, and not collapsed
  // to <4px (catches CSS-hidden code and zero-size UI). <pre> is exempt from size.
  function isVisible(el) {
    if (!(el instanceof Element)) return true;
    const cs = computed(el);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || cs.opacity === '0')) return false;
    // display:contents generates NO box (getBoundingClientRect → 0×0) but its
    // children DO render — so skip the size check, or we'd wrongly prune the whole
    // subtree (this is exactly what hid reddit's left nav, wrapped in display:contents).
    if (cs && cs.display === 'contents') return true;
    if (!el.closest('pre')) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 && r.height < 4) return false;
    }
    return true;
  }

  // Classify by COMPUTED display first (so a custom element or an <a>/<span>
  // styled display:flex/block is treated as a block, and a <div> styled
  // display:inline as inline). Tag tables are only a fallback when no computed
  // style is available (detached nodes).
  // Only `display:inline` (pure inline text flow) is inline. inline-block /
  // inline-flex / inline-grid generate a BOX (nav items, buttons, badges) and
  // must each be their OWN unit — otherwise a horizontal nav menu collapses into
  // one concatenated blob that never translates cleanly.
  function isInline(el) {
    if (!(el instanceof Element)) return false;
    const cs = computed(el);
    if (cs && cs.display) return cs.display === 'inline' || cs.display === 'contents';
    return INLINE_TAGS.has(el.tagName.toLowerCase());
  }

  // "Could this element be a unit?" — anything that generates a non-inline box.
  function isBlock(el) {
    if (!(el instanceof Element)) return false;
    const cs = computed(el);
    if (cs && cs.display) {
      const d = cs.display;
      if (d === 'none' || d === 'contents' || d === 'inline') return false;
      return true; // block / flex / grid / list-item / table / inline-block / inline-flex / …
    }
    return BLOCK_TAGS.has(el.tagName.toLowerCase());
  }

  // "Does this child BREAK a paragraph?" — a DIFFERENT question from isBlock, and
  // conflating the two silently deleted whole paragraphs (domain-design §3).
  // `inline-block` / `inline-flex` / `inline-grid` / `inline-table` are INLINE-LEVEL:
  // they sit in the parent's inline formatting context, in the line box beside the
  // text — an emoji wrapper, a badge, an inline icon. They decorate a paragraph, they
  // do not end it. Only block-level boxes do.
  function isBlockLevel(el) {
    if (!isBlock(el)) return false;
    const cs = computed(el);
    return !(cs && cs.display && cs.display.startsWith('inline-'));
  }

  // Text-bearing inline content: a non-empty text node, or an inline child that
  // holds one. Used as the guard below.
  function hasInlineText(el) {
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) { if (node.textContent.trim()) return true; continue; }
      if (!(node instanceof Element)) continue;
      if (node.classList && node.classList.contains(TRANSLATION_CLASS)) continue;
      if (EXCLUDE_TAGS.has(node.tagName.toLowerCase())) continue;
      if (isMathSubtree(node)) continue;
      if (!isVisible(node)) continue;
      if (isBlock(node) && !isContents(node)) continue;   // not inline content
      if (node.textContent && node.textContent.trim()) return true;
    }
    return false;
  }

  // Video-player regions (captions/controls + our subtitle overlay) are owned by
  // the subtitle path — recomputed once per collect pass.
  let playerRegions = [];
  function computePlayerRegions() {
    playerRegions = Array.from(document.querySelectorAll('video'))
      .map((v) => v.closest('[class*="player" i],[id*="player" i]') || v.parentElement)
      .filter(Boolean);
    // Adapter-marked player shells (domain-design §3): a platform adapter that
    // KNOWS its player's outer shell (e.g. Substack's playerShell, whose caption
    // rows / transcript scroller live OUTSIDE the closest() match above) marks
    // it with data-mt-player-region; honored generically — the segmenter itself
    // stays free of per-site branches.
    for (const el of document.querySelectorAll('[data-mt-player-region]')) playerRegions.push(el);
    const ov = document.getElementById('mt-yt-overlay');
    if (ov) playerRegions.push(ov);
    const pov = document.getElementById('mt-pod-overlay'); // parity with the yt overlay:
    if (pov) playerRegions.push(pov);                      // belt for translate=no (subtitle path owns it)
  }
  function inPlayerRegion(el) {
    for (let i = 0; i < playerRegions.length; i++) if (playerRegions[i].contains(el)) return true;
    return false;
  }

  // Non-content chrome regions (feed trends/who-to-follow sidebar, footer link
  // farm, engagement bar, compose box) — owned by the site adapter, not the
  // segmenter. See docs/domain-design.md §3: a platform adapter that KNOWS its
  // chrome marks the subtree with data-mt-skip-region; we honor the marker
  // generically (no per-site selectors here), the deliberate adapter-scoped
  // exception to "skip by content, not by region". Recomputed once per collect pass.
  let skipRegions = [];
  function computeSkipRegions() {
    skipRegions = Array.from(document.querySelectorAll('[data-mt-skip-region]'));
  }
  function inSkipRegion(el) {
    for (let i = 0; i < skipRegions.length; i++) if (skipRegions[i].contains(el)) return true;
    return false;
  }

  // Structural subtree exclusions shared by hardSkip() and hasBlockChild()
  // (docs/domain-design.md §3, 2026-12-14 1A-1): aria-hidden="true" is NOT
  // excluded — screen-reader hiding is not visual hiding (isVisible() owns visual
  // pruning). PROCESSED_ATTR stays only in hardSkip() so recollection never
  // mistakes a container of already-processed paragraphs for an unprocessed leaf.
  function isExcludedSubtree(el) {
    const tag = el.tagName.toLowerCase();
    if (EXCLUDE_TAGS.has(tag)) return true;
    if (isMathSubtree(el)) return true;
    const cls = el.className;
    if (typeof cls === 'string' && ANTIBOT_CLASS_PATTERNS.test(cls)) return true;
    // Never re-collect our OWN injected translation (else a sibling translation
    // div gets translated again → an endless cascade of translated translations).
    if (el.classList && el.classList.contains(TRANSLATION_CLASS)) return true;
    // Video captions/controls + our subtitle overlay are the subtitle path's job.
    if (inPlayerRegion(el)) return true;
    // Adapter-marked non-content chrome (data-mt-skip-region) — prune the subtree.
    if (inSkipRegion(el)) return true;
    if (el.getAttribute('translate') === 'no') return true;
    if (el.isContentEditable) return true;
    if (!isVisible(el)) return true;
    return false;
  }

  // Hard skip: reject this element AND its subtree from the walk entirely.
  function hardSkip(el) {
    if (el.hasAttribute(PROCESSED_ATTR)) return true;
    return isExcludedSubtree(el);
  }

  // Soft skip: don't make THIS element a unit, but keep descending into it.
  function softSkip(el) {
    const role = el.getAttribute('role');
    if (role && SKIP_ROLES.has(role)) return true;
    const cls = el.className;
    if (typeof cls === 'string' && SKIP_CLASS_PATTERNS.test(cls)) return true;
    return false;
  }

  // Skip by CONTENT, not by semantic region: do NOT blanket-skip
  // nav/header/footer/aside — SPAs (reddit) put real content (sidebar
  // descriptions, rules, nav labels) there, and we want to translate it. Only
  // skip when an ancestor is a control region (role) or contenteditable. (Hidden
  // / excluded subtrees are already pruned by hardSkip in the walker.)
  function isInsideSkipZone(el) {
    let parent = el.parentElement;
    while (parent && parent !== document.body) {
      if (parent.isContentEditable) return true;
      const role = parent.getAttribute('role');
      if (role && SKIP_ROLES.has(role)) return true;
      parent = parent.parentElement;
    }
    return false;
  }

  function isContents(el) { const cs = computed(el); return !!(cs && cs.display === 'contents'); }

  // A leaf block has no visible block-level element child (so it holds its own
  // text); otherwise we descend into it. Uses computed display so custom-element
  // containers (display:block) are descended, inline ones merged.
  // `display:contents` generates NO box (neither block nor inline for layout) but
  // its children DO render as blocks — so it must be treated as TRANSPARENT and
  // recursed into. Otherwise a container whose only child is a display:contents
  // wrapper (Substack's `.single-post` → `div.pencraft[display:contents]` → the
  // real paragraphs) is mis-seen as a leaf and its ENTIRE subtree is collected as
  // one giant multi-thousand-px unit (see docs/domain-design.md §3).
  function hasBlockChild(el) {
    // An inline-level child (inline-block/-flex/-grid/-table) does NOT break a
    // paragraph — but only when this element also carries text-bearing inline
    // content. With none, an all-inline-level element is a layout container (an
    // inline-block card grid) and must still be descended into, or we resurrect the
    // giant-blob failure this function exists to prevent. See domain-design §3.
    const decorated = hasInlineText(el);
    for (const child of el.children) {
      if (isExcludedSubtree(child)) continue;                     // walker rejects → not a break
      if (isBlockLevel(child)) return true;                       // block-level → real break
      if (isBlock(child)) { if (!decorated) return true; continue; } // inline-level box
      if (isContents(child) && hasBlockChild(child)) return true; // see-through wrapper
    }
    return false;
  }

  // Visibility-aware DEEP text extraction: skip excluded tags, our own injected
  // translation, and any non-rendered subtree. Collapses horizontal whitespace
  // only (keeps newlines; never forces a space into a no-space script).
  function collectText(el, out) {
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) { out.push(node.textContent); continue; }
      if (!(node instanceof Element)) continue;
      if (node.classList && node.classList.contains(TRANSLATION_CLASS)) continue;
      // 行内的 code-ish 元素要**下钻**（它的文字属于这个句子）；块级的照旧整段排除。
      if (EXCLUDE_TAGS.has(node.tagName.toLowerCase()) && !isInlineCode(node)) continue;
      if (isMathSubtree(node)) continue;
      if (!isVisible(node)) continue;
      collectText(node, out);
    }
  }
  function getTextContent(el) {
    const out = [];
    collectText(el, out);
    return out.join('').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }

  const NAV_SELECTOR = 'nav, [role="navigation"]';
  const CHROME_BAR_SELECTOR = 'header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"]';
  const DENSE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
  const SEMANTIC_SHORT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'th', 'dt', 'caption', 'figcaption']);

  function isSemanticShort(el) {
    if (!el || !(el instanceof Element)) return false;
    if (el.closest && el.closest(NAV_SELECTOR)) return false;
    if (SEMANTIC_SHORT_TAGS.has(el.tagName.toLowerCase())) return true;
    return el.getAttribute('role') === 'heading';
  }

  // Minimum length to bother translating — SCRIPT- AND ROLE-AWARE (domain-design §3).
  // CJK / Hangul / Thai are space-less and information-dense (floor 2). Outside
  // <nav> chrome, semantic headings & structured labels (h1-h6, th, dt, caption,
  // figcaption, [role="heading"]) also use floor 2 ("Coffee", "Type", "Origin").
  // Ordinary Latin/Cyrillic body prose keeps floor 10.
  function minLen(text, el) {
    if (DENSE_SCRIPT.test(text)) return 2;
    if (isSemanticShort(el)) return 2;
    return 10;
  }

  // Clipped single-line chrome guard (domain-design §3, 2026-12-14 1B-1):
  // Skip leaves constrained to < 1.8 × lineHeight inside an overflow-y: hidden|clip
  // box (fixed-height single-line bars, nowrap/ellipsis pills, -webkit-line-clamp:1),
  // without touching auto-height clearfix headings (e.g. Wikipedia h2 { overflow:hidden })
  // or multi-line clamped headlines (webkitLineClamp >= 2 or h >= 1.8 × lh).
  function isClippedSingleLine(el) {
    const ownCs = computed(el);
    if (!ownCs) return false;
    const fs = parseFloat(ownCs.fontSize) || 16;
    const lh = (ownCs.lineHeight && ownCs.lineHeight !== 'normal')
      ? (parseFloat(ownCs.lineHeight) || fs * 1.2)
      : fs * 1.2;
    const cap = 1.8 * lh;
    const isHeading = isSemanticShort(el);
    let cur = el, depth = 0;
    while (cur && cur !== document.body && cur !== document.documentElement && depth < 6) {
      const cs = cur === el ? ownCs : computed(cur);
      if (cs && (cs.overflowY === 'hidden' || cs.overflowY === 'clip')) {
        const clamp = parseInt(cs.webkitLineClamp, 10);
        if (clamp >= 2) { cur = cur.parentElement; depth++; continue; }
        const r = cur.getBoundingClientRect();
        if (clamp === 1 && r.height > 0 && r.height < cap) return true;
        const maxH = (cs.maxHeight && cs.maxHeight !== 'none') ? parseFloat(cs.maxHeight) : NaN;
        if (isFinite(maxH) && maxH > 0 && maxH < cap) return true;
        if (r.height > 0 && r.height < cap) {
          if (cs.whiteSpace === 'nowrap' || cs.textOverflow === 'ellipsis') return true;
          if (cur.style && cur.style.height && cur.style.height !== 'auto') return true;
          if (cur.scrollHeight > cur.clientHeight + 2) return true;
          if (cur !== el && !isHeading) return true;
          if (!isHeading && cur.closest && cur.closest(CHROME_BAR_SELECTOR)
            && cs.lineHeight !== 'normal' && Math.abs(r.height - lh) < 2) return true;
        }
      }
      cur = cur.parentElement;
      depth++;
    }
    return false;
  }

  // Short <nav> link-only guard (domain-design §3, 2026-12-14 1B-1):
  // Inside <nav> / [role="navigation"], skip short link-only leaves (< 25 Latin chars
  // or < 3 words; < 8 CJK/Hangul/Thai chars) so top navbars and tab strips don't
  // duplicate/clip, while real multi-word prose/descriptions inside nav still translate.
  function isLinkOnly(el) {
    if (el.tagName.toLowerCase() === 'a') return true;
    if (el.closest && el.closest('a')) return true;
    const links = el.querySelectorAll ? el.querySelectorAll('a') : [];
    if (!links.length) return false;
    let linkLen = 0;
    for (const a of links) linkLen += getTextContent(a).length;
    const totalLen = getTextContent(el).length;
    return totalLen > 0 && linkLen >= totalLen * 0.9;
  }
  function isShortNavLink(el, text) {
    if (!el.closest || !el.closest(NAV_SELECTOR)) return false;
    if (!isLinkOnly(el)) return false;
    if (DENSE_SCRIPT.test(text)) return text.length < 8;
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    return text.length < 25 || words < 3;
  }

  // Non-translatable text: pure symbols/numbers, a bare URL/email/@/#, or code.
  function isUntranslatable(text) {
    // Unicode-aware "no letters at all" check. (Must use \p{L}, NOT [\W] — JS \w
    // is ASCII-only, so [\W] would wrongly flag ALL non-Latin scripts — Japanese,
    // Chinese, Korean, Arabic — as pure symbols and skip them.)
    if (!/\p{L}/u.test(text)) return true;
    if (/^https?:\/\/\S+$/.test(text)) return true;
    if (/^[\w.+-]+@[\w.-]+\.\w+$/.test(text)) return true;
    if (/^[@#]\S+$/.test(text)) return true;
    if (typeof TranslationCore !== 'undefined' && TranslationCore.looksLikeCode(text)) return true;
    return false;
  }

  // ─── Collect translatable leaf-block units ────────────────────────────
  function collectUnits(root = document.body) {
    const nodes = [];
    computePlayerRegions();
    computeSkipRegions();
    walkRoot(root, nodes);
    return nodes;
  }

  // Walk one tree (document or a shadowRoot). Recurses into every OPEN shadow
  // root — web components (reddit's <shreddit-*> nav / sidebar / description) keep
  // their content in shadow DOM, which a plain document.body walk never enters.
  function walkRoot(root, nodes) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode(el) { return hardSkip(el) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; }
    });
    let el;
    while ((el = walker.nextNode())) {
      if (el.shadowRoot && el.shadowRoot.mode === 'open') walkRoot(el.shadowRoot, nodes);
      if (!isBlock(el)) continue;
      if (hasBlockChild(el)) continue;     // container → descend, don't collect
      if (softSkip(el)) continue;
      if (isInsideSkipZone(el)) continue;
      const text = getTextContent(el);
      if (text.length < minLen(text, el)) continue;
      if (isUntranslatable(text)) continue;
      if (isShortNavLink(el, text)) continue;
      if (isClippedSingleLine(el)) continue;
      el.setAttribute(TRANSLATABLE_ATTR, '1');
      nodes.push(el);
    }
  }

  function markProcessed(el, translatedText) {
    // Idempotent: if a translation child already exists, don't add another.
    if (el.querySelector(`:scope > .${TRANSLATION_CLASS}`)) {
      el.setAttribute(PROCESSED_ATTR, '1');
      return;
    }
    el.setAttribute(PROCESSED_ATTR, '1');
    const div = document.createElement('div');
    div.className = TRANSLATION_CLASS;
    div.textContent = translatedText;
    el.appendChild(div);
  }

  function removeTranslations(root = document.body) {
    root.querySelectorAll(`.${TRANSLATION_CLASS}`).forEach(el => el.remove());
    root.querySelectorAll(`[${PROCESSED_ATTR}]`).forEach(el => el.removeAttribute(PROCESSED_ATTR));
  }

  function isAlreadyTranslated(el) { return el.hasAttribute(PROCESSED_ATTR); }

  return {
    collectUnits,
    collectParagraphs: collectUnits, // backward-compatible alias
    markProcessed,
    removeTranslations,
    isAlreadyTranslated,
    getTextContent,
    isVisible,
    isInline,
    isBlock,
    TRANSLATION_CLASS,
    PROCESSED_ATTR,
    TRANSLATABLE_ATTR
  };
})();
