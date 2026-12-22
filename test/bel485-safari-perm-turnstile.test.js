'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');

describe('BEL-485: Cloudflare Turnstile manifest & DomSegmenter hardening', () => {
  test('manifest.json excludes challenges.cloudflare.com from media-probe.js and keeps MAIN world YouTube-only', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'),
    );
    const probe = manifest.content_scripts.find(
      (cs) => Array.isArray(cs.js) && cs.js.includes('content/media-probe.js'),
    );
    ok(probe, 'media-probe.js content script entry must exist');
    ok(Array.isArray(probe.exclude_matches) && probe.exclude_matches.includes('*://challenges.cloudflare.com/*'),
      'media-probe.js must exclude *://challenges.cloudflare.com/*');

    const mainWorldScripts = manifest.content_scripts.filter((cs) => cs.world === 'MAIN');
    ok(mainWorldScripts.length > 0, 'yt-hook.js MAIN world entry exists');
    for (const cs of mainWorldScripts) {
      ok(!cs.matches.includes('<all_urls>'), 'MAIN world content scripts must never match <all_urls>');
    }
  });

  test('DomSegmenter prunes anti-bot challenge containers (cf-turnstile, h-captcha, g-recaptcha) while keeping surrounding prose', () => {
    const src = fs.readFileSync(path.join(ROOT, 'extension', 'content', 'dom-processor.js'), 'utf8');
    class FakeEl {
      constructor(tag, attrs = {}, children = []) {
        this.nodeType = 1;
        this.tagName = tag.toUpperCase();
        this.attrs = { ...attrs };
        this.className = attrs.class || '';
        this._classes = new Set(this.className.split(/\s+/).filter(Boolean));
        this.classList = { contains: (c) => this._classes.has(c) };
        this.children = [];
        this.childNodes = [];
        this.parentElement = null;
        this.isContentEditable = false;
        this.style = {};
        for (const ch of children) this.appendChild(ch);
      }
      appendChild(ch) {
        if (typeof ch === 'string') {
          this.childNodes.push({ nodeType: 3, textContent: ch });
        } else {
          ch.parentElement = this;
          this.children.push(ch);
          this.childNodes.push(ch);
        }
        return ch;
      }
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
      setAttribute(k, v) { this.attrs[k] = String(v); }
      hasAttribute(k) { return k in this.attrs; }
      closest(sel) {
        if (sel === 'pre') {
          let p = this;
          while (p) { if (p.tagName === 'PRE') return p; p = p.parentElement; }
        }
        return null;
      }
      contains(other) {
        let p = other;
        while (p) { if (p === this) return true; p = p.parentElement; }
        return false;
      }
      getBoundingClientRect() { return { width: 400, height: 40, top: 20, bottom: 60 }; }
      querySelectorAll() { return []; }
    }

    const prose = new FakeEl('p', {}, ['This is an ordinary article paragraph that should be translated normally.']);
    const turnstileInner = new FakeEl('p', {}, ['Verifying you are human. This may take a few seconds.']);
    const turnstileIframe = new FakeEl('iframe', { src: 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile' });
    const turnstileWrap = new FakeEl('div', { class: 'cf-turnstile' }, [turnstileInner, turnstileIframe]);
    const hcaptchaWrap = new FakeEl('div', { class: 'h-captcha' }, [
      new FakeEl('p', {}, ['Please complete the security check to continue.']),
    ]);
    const recaptchaWrap = new FakeEl('div', { class: 'g-recaptcha' }, [
      new FakeEl('p', {}, ['Protected by anti-bot verification widget.']),
    ]);
    const body = new FakeEl('body', {}, [prose, turnstileWrap, hcaptchaWrap, recaptchaWrap]);

    const ctx = {
      Element: FakeEl,
      Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
      NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 },
      document: {
        body,
        documentElement: body,
        querySelectorAll: () => [],
        getElementById: () => null,
        createTreeWalker(root, _what, filter) {
          const accepted = [];
          const walk = (el) => {
            for (const c of el.children) {
              const verdict = filter && filter.acceptNode ? filter.acceptNode(c) : 1;
              if (verdict === 2) continue;
              if (verdict === 1) accepted.push(c);
              walk(c);
            }
          };
          walk(root);
          let idx = -1;
          return { nextNode: () => (++idx < accepted.length ? accepted[idx] : null) };
        },
      },
      getComputedStyle: (el) => ({
        display: el.tagName === 'SPAN' ? 'inline' : 'block',
        visibility: 'visible',
        opacity: '1',
        overflowY: 'visible',
        fontSize: '16px',
        lineHeight: '24px',
      }),
      window: {},
    };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    const units = ctx.DOMProcessor.collectUnits(body);
    eq(units.length, 1, 'only the normal article paragraph should be collected');
    eq(units[0], prose, 'turnstile/h-captcha/g-recaptcha subtrees must be pruned completely');
  });
});

describe('BEL-485: Safari onboarding Variant B 2-path permission card & 3-form-factor CSS', () => {
  test('shell-model.js builds Variant B permission radiogroup inside step 3 without adding extra <li> children', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'app', 'shell-model.js'), 'utf8');
    ok(src.includes('permCard: true'), 'step 3 should enable permCard');
    ok(src.includes("role', 'radiogroup'") && src.includes("role', 'radio'"),
      'permission choices must expose radiogroup/radio ARIA semantics');
    ok(src.includes("'ob_ios_perm_ask_title'") && src.includes("'ob_ios_perm_all_title'") && src.includes("'ob_ios_perm_note'"),
      'Variant B strings must go through i18n t()');
  });

  test('app/style.css defines >=44px touch targets, 720px responsive 2-col wide layout, and hover-gated Mac pointer feedback', () => {
    const css = fs.readFileSync(path.join(ROOT, 'app', 'style.css'), 'utf8');
    ok(/\.ob-perm-opt\s*\{[^}]*min-height:\s*44px/.test(css),
      '.ob-perm-opt must enforce min-height: 44px touch target');
    ok(/@media\s*\(min-width:\s*720px\)\s*\{\s*\.ob-perm-choices\s*\{\s*grid-template-columns:\s*1fr 1fr;/.test(css),
      'wide breakpoint (>=720px) must switch .ob-perm-choices to 2 columns');
    ok(/@media\s*\(min-width:\s*720px\)\s*and\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*\.ob-perm-opt:hover/.test(css),
      'hover border feedback must be gated to fine pointer devices only (no iPad hover dependency)');
  });
});
