// app/native-file-export.js — JS half of the native file export bridge (BEL-435).
// Native half: app/native/file-export-bridge.swift (channel: mtFileExport; macOS + iOS).
(function () {
  'use strict';
  const CHANNEL = 'mtFileExport';
  const pending = new Map();
  let seq = 0;

  function available() {
    try {
      return !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers[CHANNEL]);
    } catch (_) {
      return false;
    }
  }

  function bytesToBase64(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < u8.length; i += CHUNK) {
      const slice = u8.subarray(i, Math.min(i + CHUNK, u8.length));
      let s = '';
      for (let j = 0; j < slice.length; j++) s += String.fromCharCode(slice[j]);
      parts.push(s);
    }
    return btoa(parts.join(''));
  }

  function nextId() {
    seq += 1;
    return 'exp-' + seq + '-' + Date.now().toString(36);
  }

  function onNative(msg) {
    if (!msg || !msg.id) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    entry.resolve({
      ok: msg.ok === true,
      canceled: msg.canceled === true,
      code: msg.code ? String(msg.code) : '',
      message: msg.message ? String(msg.message) : '',
    });
  }

  function save(payload) {
    return new Promise((resolve) => {
      if (!available()) {
        resolve({ ok: false, canceled: false, code: 'no_bridge', message: 'Native export bridge unavailable' });
        return;
      }
      const p = payload || {};
      const filename = String(p.filename || '').trim();
      if (!filename) {
        resolve({ ok: false, canceled: false, code: 'invalid_filename', message: 'Missing filename' });
        return;
      }
      let base64;
      try {
        base64 = bytesToBase64(p.bytes);
      } catch (e) {
        resolve({ ok: false, canceled: false, code: 'encode_failed', message: (e && e.message) || 'Base64 encode failed' });
        return;
      }
      const id = nextId();
      pending.set(id, { resolve });
      try {
        window.webkit.messageHandlers[CHANNEL].postMessage({
          id,
          filename,
          mime: String(p.mime || ''),
          base64,
        });
      } catch (e) {
        pending.delete(id);
        resolve({ ok: false, canceled: false, code: 'post_failed', message: (e && e.message) || 'Bridge post failed' });
      }
    });
  }

  window.AppFileExport = { available, save, onNative };
})();
