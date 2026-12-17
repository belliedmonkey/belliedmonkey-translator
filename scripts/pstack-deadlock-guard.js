#!/usr/bin/env node
'use strict';
// scripts/pstack-deadlock-guard.js — Antigravity PreToolUse hook (BEL-428 / pstack /correct).
//
// Configured in .agents/hooks.json (working directory = .agents/):
//   1. write_file / edit_file on ANY *.swift path (including out-of-repo scratch probes):
//      runs scripts/check-swift-sa-finalize.js on the resulting file content and denies
//      writes containing Apple SpeechAnalyzer finalize(through:) deadlock patterns.
//   2. run_command without IsDaemon=true and without NotificationTimeoutSeconds:
//      injects a default NotificationTimeoutSeconds (180s) via `overwrite` so hung
//      background tasks wake the agent instead of stalling silently for hours.

const fs = require('fs');
const Gate = require('./check-swift-sa-finalize.js');

const DEFAULT_TIMEOUT_SEC = 180;

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function simulateSwiftContent(toolName, args, filePath) {
  if (toolName === 'write_file') {
    const content = typeof args.Content === 'string' ? args.Content : '';
    if (args.Append === true && fs.existsSync(filePath)) {
      try {
        return fs.readFileSync(filePath, 'utf8') + content;
      } catch (_) {
        return content;
      }
    }
    return content;
  }

  if (toolName === 'edit_file') {
    let base = '';
    try {
      if (fs.existsSync(filePath)) base = fs.readFileSync(filePath, 'utf8');
    } catch (_) {
      return null;
    }
    if (Array.isArray(args.Edits) && args.Edits.length > 0) {
      let next = base;
      for (const e of args.Edits) {
        if (!e || typeof e.Target !== 'string' || typeof e.Replacement !== 'string') continue;
        if (!next.includes(e.Target)) continue;
        next = next.split(e.Target).join(e.Replacement);
      }
      return next;
    }
    if (typeof args.Target === 'string' && typeof args.Replacement === 'string') {
      if (!base.includes(args.Target)) return base;
      return base.split(args.Target).join(args.Replacement);
    }
    return base;
  }

  return null;
}

function evaluatePreToolUse(payload) {
  const tc = payload && payload.toolCall;
  if (!tc || typeof tc.name !== 'string') return {};
  const args = tc.args && typeof tc.args === 'object' ? tc.args : {};

  if (tc.name === 'write_file' || tc.name === 'edit_file') {
    const filePath = typeof args.Path === 'string' ? args.Path : '';
    if (!filePath || !filePath.toLowerCase().endsWith('.swift')) return {};

    const nextSrc = simulateSwiftContent(tc.name, args, filePath);
    if (typeof nextSrc !== 'string') return {};

    const violations = Gate.checkSwiftSource(nextSrc, filePath);
    if (violations.length > 0) {
      const lines = violations.map(
        (v) => `- [${v.rule}] ${v.file}:${v.line}: ${v.message}\n  Fix: ${v.fix}`
      );
      return {
        decision: 'deny',
        reason: `[pstack /correct · BEL-428] Blocked Swift SpeechAnalyzer deadlock pattern before writing file:\n${lines.join('\n')}`,
      };
    }
    return {};
  }

  if (tc.name === 'run_command') {
    if (args.IsDaemon === true) return {};
    const existing = Number(args.NotificationTimeoutSeconds);
    if (Number.isFinite(existing) && existing > 0) return {};
    return {
      decision: 'allow',
      overwrite: {
        NotificationTimeoutSeconds: DEFAULT_TIMEOUT_SEC,
      },
    };
  }

  return {};
}

function main() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch (_) {
    emit({});
    return;
  }
  if (!raw.trim()) {
    emit({});
    return;
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (_) {
    emit({});
    return;
  }
  emit(evaluatePreToolUse(payload));
}

if (require.main === module) {
  main();
}

module.exports = {
  DEFAULT_TIMEOUT_SEC,
  evaluatePreToolUse,
  simulateSwiftContent,
};
