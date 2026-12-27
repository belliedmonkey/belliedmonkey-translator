// live-ducking-guard.js — BEL-570: Pure JS live-gated original video volume
// ducking guard (zero models, zero external deps, brand-free for all flavors).
//
// Invariant: original media volume is NEVER lowered while TTS is merely queued,
// synthesizing, silent, stalled, or failed. Volume ducks ONLY while live TTS
// playback audio is confirmed active, and snaps immediately back to full volume
// on any error, cancel, or stall.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LiveDuckingGuard = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  function createLiveDuckingGuard(opts) {
    const o = opts || {};
    const fullVolume = o.fullVolume != null ? Number(o.fullVolume) : 1.0;
    const duckedVolume = Math.max(0.05, Math.min(1.0, o.duckedVolume != null ? Number(o.duckedVolume) : 0.22));
    const releaseHoldMs = Math.max(0, o.releaseHoldMs != null ? Number(o.releaseHoldMs) : 350);

    let ttsActive = false;
    let liveConfirmed = false;
    let lastNaturalEndMs = null;

    function onRequested() {
      ttsActive = true;
      liveConfirmed = false;
      lastNaturalEndMs = null;
    }

    function onLiveAudio() {
      if (ttsActive) {
        liveConfirmed = true;
        lastNaturalEndMs = null;
      }
    }

    function onNaturalFinish(nowMs) {
      const wasLive = liveConfirmed;
      ttsActive = false;
      liveConfirmed = false;
      lastNaturalEndMs = wasLive ? nowMs : null;
    }

    function onAbortOrError() {
      ttsActive = false;
      liveConfirmed = false;
      lastNaturalEndMs = null;
    }

    function targetVolume(nowMs) {
      if (ttsActive && liveConfirmed) return duckedVolume;
      if (lastNaturalEndMs != null && (nowMs - lastNaturalEndMs) < releaseHoldMs) return duckedVolume;
      return fullVolume;
    }

    function isDucked(nowMs) {
      return targetVolume(nowMs) < fullVolume;
    }

    return {
      onRequested,
      onLiveAudio,
      onNaturalFinish,
      onAbortOrError,
      targetVolume,
      isDucked,
    };
  }

  return { createLiveDuckingGuard };
});
