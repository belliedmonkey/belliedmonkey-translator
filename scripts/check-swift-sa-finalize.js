#!/usr/bin/env node
'use strict';
// scripts/check-swift-sa-finalize.js — Static gate preventing Apple SpeechAnalyzer
// finalize(through:) deadlocks (BEL-428 / pstack /correct).
//
// Mistake classes caught (both reproduced in repo history):
//   1. SA_SYNC_FINALIZE_IN_FEED_LOOP: Calling `await <analyzer>.finalize(through:)`
//      synchronously inside (or via an async helper called synchronously from) an
//      AsyncStream audio-feeding loop / pre-finish stream without wrapping it in a
//      detached/concurrent `Task { ... }`. Apple SpeechAnalyzer.finalize(through:)
//      can wait for further audio or stream completion, deadlocking a single-task
//      producer loop (reproduced 2026-12-17 in BEL-408 probe-cut.swift).
//   2. SA_TASKGROUP_CANCEL_FINALIZE: Racing `SpeechAnalyzer.finalize*()` inside
//      `withTaskGroup` / `withThrowingTaskGroup` as an in-process deadline.
//      finalize(through:) / finalizeAndFinish*() do not observe Swift Task
//      cancellation, so the task group waits forever for the cancelled child
//      (documented in eval/baselines/asr/product-asr-mac.swift).
//
// Inline exception format (pstack /correct standard):
//   // pstack-allow: SA_SYNC_FINALIZE_IN_FEED_LOOP (reason: ..., expires: YYYY-MM-DD, approved-by: <name>)

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..');
const DEFAULT_SCAN_DIRS = ['app', 'eval', 'scripts'];

function stripSwiftCommentsAndStrings(src) {
  const n = src.length;
  const out = new Array(n);
  let i = 0;

  while (i < n) {
    const c = src[i];
    const next = i + 1 < n ? src[i + 1] : '';

    // Line comment // ...
    if (c === '/' && next === '/') {
      out[i++] = ' ';
      out[i++] = ' ';
      while (i < n && src[i] !== '\n') {
        out[i++] = ' ';
      }
      continue;
    }

    // Nested block comment /* ... /* ... */ ... */
    if (c === '/' && next === '*') {
      let depth = 1;
      out[i++] = ' ';
      out[i++] = ' ';
      while (i < n && depth > 0) {
        if (src[i] === '/' && i + 1 < n && src[i + 1] === '*') {
          depth++;
          out[i++] = ' ';
          out[i++] = ' ';
        } else if (src[i] === '*' && i + 1 < n && src[i + 1] === '/') {
          depth--;
          out[i++] = ' ';
          out[i++] = ' ';
        } else {
          out[i] = src[i] === '\n' ? '\n' : ' ';
          i++;
        }
      }
      continue;
    }

    // Raw string literals #"..."# or #"""..."""#
    if (c === '#') {
      let hashes = 0;
      let j = i;
      while (j < n && src[j] === '#') {
        hashes++;
        j++;
      }
      if (j < n && src[j] === '"') {
        const isMultiline = j + 2 < n && src[j + 1] === '"' && src[j + 2] === '"';
        const openEnd = isMultiline ? j + 3 : j + 1;
        while (i < openEnd) {
          out[i++] = ' ';
        }
        const closeQuote = (isMultiline ? '"""' : '"') + '#'.repeat(hashes);
        const escPrefix = '\\' + '#'.repeat(hashes);
        while (i < n) {
          if (src.startsWith(closeQuote, i)) {
            for (let k = 0; k < closeQuote.length; k++) out[i++] = ' ';
            break;
          }
          if (!isMultiline && src[i] === '\n') {
            out[i++] = '\n';
            break;
          }
          if (src.startsWith(escPrefix, i) && i + escPrefix.length < n) {
            for (let k = 0; k < escPrefix.length; k++) out[i++] = ' ';
            out[i] = src[i] === '\n' ? '\n' : ' ';
            i++;
            continue;
          }
          out[i] = src[i] === '\n' ? '\n' : ' ';
          i++;
        }
        continue;
      }
    }

    // Standard single-line or multiline string literal
    if (c === '"') {
      const isMultiline = i + 2 < n && src[i + 1] === '"' && src[i + 2] === '"';
      if (isMultiline) {
        out[i++] = ' ';
        out[i++] = ' ';
        out[i++] = ' ';
        while (i < n) {
          if (src[i] === '\\' && i + 1 < n) {
            out[i++] = ' ';
            out[i] = src[i] === '\n' ? '\n' : ' ';
            i++;
            continue;
          }
          if (i + 2 < n && src[i] === '"' && src[i + 1] === '"' && src[i + 2] === '"') {
            out[i++] = ' ';
            out[i++] = ' ';
            out[i++] = ' ';
            break;
          }
          out[i] = src[i] === '\n' ? '\n' : ' ';
          i++;
        }
      } else {
        out[i++] = ' ';
        while (i < n) {
          if (src[i] === '\\' && i + 1 < n) {
            out[i++] = ' ';
            out[i] = src[i] === '\n' ? '\n' : ' ';
            i++;
            continue;
          }
          if (src[i] === '"') {
            out[i++] = ' ';
            break;
          }
          if (src[i] === '\n') {
            out[i++] = '\n';
            break;
          }
          out[i++] = ' ';
        }
      }
      continue;
    }

    out[i] = c;
    i++;
  }

  return out.join('');
}

function lineNumberAt(src, idx) {
  let line = 1;
  for (let i = 0; i < idx && i < src.length; i++) {
    if (src[i] === '\n') line++;
  }
  return line;
}

function lineTextAt(src, lineNum) {
  const lines = src.split('\n');
  return lines[lineNum - 1] || '';
}

function parseAllowComment(rawLine, ruleId, nowDate) {
  const m = rawLine.match(/\/\/\s*pstack-allow:\s*([A-Z0-9_]+)\s*\(([^)]+)\)/);
  if (!m || m[1] !== ruleId) return null;
  const meta = m[2];
  const reasonM = meta.match(/reason:\s*([^,)]+)/i);
  const expM = meta.match(/expires:\s*(\d{4}-\d{2}-\d{2})/i);
  const appM = meta.match(/approved-by:\s*([^,)]+)/i);
  if (!reasonM || !expM || !appM) return { valid: false, why: 'incomplete pstack-allow metadata (need reason, expires, approved-by)' };
  const today = (nowDate || new Date()).toISOString().slice(0, 10);
  if (expM[1] < today) return { valid: false, why: `pstack-allow expired on ${expM[1]}` };
  return { valid: true, expires: expM[1], approvedBy: appM[1].trim() };
}

function extractHeaderBeforeBrace(stripped, openIdx) {
  let i = openIdx - 1;
  let parenDepth = 0;
  let bracketDepth = 0;
  while (i >= 0) {
    const ch = stripped[i];
    if (ch === ')') {
      parenDepth++;
    } else if (ch === '(') {
      if (parenDepth > 0) parenDepth--;
      else break;
    } else if (ch === ']') {
      bracketDepth++;
    } else if (ch === '[') {
      if (bracketDepth > 0) bracketDepth--;
      else break;
    } else if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === '{' || ch === '}' || ch === ';') break;
    }
    i--;
  }
  const raw = stripped.slice(i + 1, openIdx);
  // Keep only the tail from the last blank-line or statement start if multi-line header.
  // Walk backwards across lines while the current line looks like a continuation or keyword header.
  const lines = raw.split('\n');
  let startLine = lines.length - 1;
  while (startLine > 0) {
    const prev = lines[startLine - 1].trim();
    const cur = lines[startLine].trim();
    if (!prev) break;
    // Stop if the previous line looks like a complete unrelated statement (does not end with
    // opening delimiter / comma / operator / arrow / keyword) unless current line starts with
    // closing paren or continuation token.
    const prevContinues = /[,(\[=+\-*/&|?:]$|->$|throws$|async$|where$|in$|do$|else$|repeat$|while$|for$|func$|Task(?:\.detached)?$/.test(prev);
    const curContinues = /^[)\],.:?]|^(?:throws|async|where|->|else)\b/.test(cur);
    const curIsBare = cur === '';
    if (prevContinues || curContinues || curIsBare) {
      startLine--;
    } else {
      break;
    }
  }
  return lines.slice(startLine).join(' ').replace(/\s+/g, ' ').trim();
}

function classifyBlock(header) {
  // Trailing closure of Task { ... } / Task(...) { ... } / Task<T, E> { ... } / Task.detached(...) { ... }
  // Strip one optional trailing balanced (...) and <...> from the end of header.
  let tail = header.trim();
  if (tail.endsWith(')')) {
    let depth = 0;
    let idx = tail.length - 1;
    for (; idx >= 0; idx--) {
      if (tail[idx] === ')') depth++;
      else if (tail[idx] === '(') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth === 0) {
      const beforeParen = tail.slice(0, idx).trim();
      if (/\bTask(?:\s*<[^>]*>)?(?:\s*\.\s*detached)?$/.test(beforeParen)) {
        return { kind: 'task', name: null };
      }
      if (/\bwith(?:Throwing)?(?:Discarding)?TaskGroup$/.test(beforeParen)) {
        return { kind: 'taskgroup', name: null };
      }
    }
  }
  if (/\bTask(?:\s*<[^>]*>)?(?:\s*\.\s*detached)?$/.test(tail)) {
    return { kind: 'task', name: null };
  }
  if (/\bwith(?:Throwing)?(?:Discarding)?TaskGroup\b/.test(tail)) {
    return { kind: 'taskgroup', name: null };
  }
  const fnMatch = tail.match(/\bfunc\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(/);
  if (fnMatch) {
    return {
      kind: 'func',
      name: fnMatch[1],
      isAsync: /\basync\b/.test(tail),
    };
  }
  if (/^(?:[A-Za-z_][A-Za-z0-9_]*\s*:\s*)?(?:while|for|repeat)\b/.test(tail)) {
    return { kind: 'loop', name: null };
  }
  return { kind: 'other', name: null };
}

function buildBraceBlocks(stripped) {
  const root = {
    id: 0,
    start: 0,
    end: stripped.length,
    parent: null,
    children: [],
    header: '',
    kind: 'root',
    name: null,
    isAsync: false,
  };
  const all = [root];
  const stack = [root];

  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (ch === '{') {
      const header = extractHeaderBeforeBrace(stripped, i);
      const info = classifyBlock(header);
      const node = {
        id: all.length,
        start: i,
        end: stripped.length,
        parent: stack[stack.length - 1],
        children: [],
        header,
        kind: info.kind,
        name: info.name,
        isAsync: Boolean(info.isAsync),
      };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
      all.push(node);
    } else if (ch === '}') {
      if (stack.length > 1) {
        const top = stack.pop();
        top.end = i;
      }
    }
  }
  return { root, all };
}

function innermostBlockAt(root, idx) {
  let cur = root;
  while (true) {
    let next = null;
    for (const child of cur.children) {
      if (idx > child.start && idx < child.end) {
        next = child;
        break;
      }
    }
    if (!next) return cur;
    cur = next;
  }
}

function ancestorChain(block) {
  const chain = [];
  let cur = block;
  while (cur) {
    chain.push(cur);
    cur = cur.parent;
  }
  return chain;
}

function matchesInSlice(stripped, start, end, regex) {
  const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g');
  const slice = stripped.slice(start, end);
  const out = [];
  let m;
  while ((m = re.exec(slice)) !== null) {
    out.push({ index: start + m.index, match: m });
  }
  return out;
}

function hasTaskBetween(innerBlock, outerExclusive) {
  let cur = innerBlock;
  while (cur && cur !== outerExclusive) {
    if (cur.kind === 'task') return true;
    cur = cur.parent;
  }
  return false;
}

function checkSwiftSource(src, filePath = '<stdin>', opts = {}) {
  const stripped = stripSwiftCommentsAndStrings(src);
  if (!/\b(?:SpeechAnalyzer|AnalyzerInput)\b/.test(stripped)) {
    return [];
  }

  const { root } = buildBraceBlocks(stripped);
  const violations = [];
  const nowDate = opts.nowDate || new Date();

  const yieldMatches = matchesInSlice(stripped, 0, stripped.length, /\.\s*yield\s*\(/);
  const finishMatches = matchesInSlice(stripped, 0, stripped.length, /\.\s*finish\s*\(\s*\)/);

  // Loops that contain at least one `.yield(` call directly (not inside a detached Task).
  const feedLoops = new Set();
  for (const ym of yieldMatches) {
    const yBlock = innermostBlockAt(root, ym.index);
    for (const b of ancestorChain(yBlock)) {
      if (b.kind === 'task') break;
      if (b.kind === 'loop') feedLoops.add(b);
    }
  }

  // Rule 1: SA_SYNC_FINALIZE_IN_FEED_LOOP
  // Match `.finalize(through:` (distinct from `.finalizeAndFinish(through:`).
  const finalizeThroughMatches = matchesInSlice(stripped, 0, stripped.length, /\.\s*finalize\s*\(\s*through\s*:/);

  for (const fm of finalizeThroughMatches) {
    const pos = fm.index;
    const line = lineNumberAt(src, pos);
    const rawLine = lineTextAt(src, line);
    const allow = parseAllowComment(rawLine, 'SA_SYNC_FINALIZE_IN_FEED_LOOP', nowDate);
    if (allow && allow.valid) continue;

    const block = innermostBlockAt(root, pos);
    const chain = ancestorChain(block);

    // Walk from innermost block outward. Stop at the first `Task` or `func` boundary to
    // distinguish an inner async `Task { finalize }` from an outer `Task { while { yield; finalize } }`.
    let enclosingFeedLoop = null;
    let enclosingAsyncFunc = null;
    let isolatedInsideHelperTask = false;
    for (const b of chain) {
      if (b.kind === 'loop' && feedLoops.has(b)) {
        enclosingFeedLoop = b;
        break;
      }
      if (b.kind === 'task') {
        // Isolated from any outer feed loop or enclosing async helper.
        isolatedInsideHelperTask = true;
        break;
      }
      if (b.kind === 'func' && b.isAsync && !enclosingAsyncFunc) {
        enclosingAsyncFunc = b;
      }
    }

    let reason = null;
    if (enclosingFeedLoop) {
      reason = 'Synchronous `await ...finalize(through:)` inside an AsyncStream `.yield(...)` feed loop deadlocks Apple SpeechAnalyzer when the analyzer waits for further audio or stream end.';
    } else if (!isolatedInsideHelperTask && enclosingAsyncFunc && feedLoops.size > 0) {
      // Check if any feed loop synchronously awaits this async helper without wrapping in Task { ... }.
      const callRe = new RegExp(`\\bawait\\s+(?:self\\s*\\.\\s*)?${enclosingAsyncFunc.name}\\s*\\(`, 'g');
      const helperCalls = matchesInSlice(stripped, 0, stripped.length, callRe);
      for (const hc of helperCalls) {
        const hBlock = innermostBlockAt(root, hc.index);
        let hInFeedLoop = false;
        for (const b of ancestorChain(hBlock)) {
          if (b.kind === 'task') break;
          if (b.kind === 'loop' && feedLoops.has(b)) { hInFeedLoop = true; break; }
        }
        if (hInFeedLoop) {
          const callLine = lineNumberAt(src, hc.index);
          reason = `Synchronous \`await ...finalize(through:)\` in async helper \`${enclosingAsyncFunc.name}()\` is awaited synchronously from a \`.yield(...)\` feed loop (line ${callLine}), which deadlocks Apple SpeechAnalyzer.`;
          break;
        }
      }
    }

    // Sequential feed (no loop) in the same execution scope (`func`, `task`, or `root`):
    // `.yield(` runs before finalize, `.finish()` has not run yet, and stream activity continues
    // in the same scope without isolating finalize in a nested `Task`.
    if (!reason && yieldMatches.length > 0) {
      const execScope = chain.find((b) => b.kind === 'task' || b.kind === 'func') || root;
      const yieldsInScope = yieldMatches.filter(
        (y) => y.index > execScope.start && y.index < execScope.end && !hasTaskBetween(innermostBlockAt(root, y.index), execScope)
      );
      const finishesInScope = finishMatches.filter(
        (f) => f.index > execScope.start && f.index < execScope.end && !hasTaskBetween(innermostBlockAt(root, f.index), execScope)
      );
      const hasYieldBefore = yieldsInScope.some((y) => y.index < pos);
      const hasFinishBefore = finishesInScope.some((f) => f.index < pos);
      const hasStreamActivityAfter =
        yieldsInScope.some((y) => y.index > pos) || finishesInScope.some((f) => f.index > pos);
      if (hasYieldBefore && !hasFinishBefore && hasStreamActivityAfter) {
        reason = 'Synchronous `await ...finalize(through:)` runs after `.yield(...)` and before `.finish()` on the same async stream producer, which can deadlock Apple SpeechAnalyzer.';
      }
    }

    if (reason) {
      violations.push({
        rule: 'SA_SYNC_FINALIZE_IN_FEED_LOOP',
        file: filePath,
        line,
        code: rawLine.trim(),
        message: reason,
        fix: 'Dispatch mid-stream finalize in an async `Task { try? await analyzer.finalize(through: through) }` (see app/native/speech-bridge.swift & eval/bench/runners/sa-batch-mac.swift), or only await `finalizeAndFinish(through:)` after calling `cont.finish()`.',
        allowError: allow && !allow.valid ? allow.why : undefined,
      });
    }
  }

  // Rule 2: SA_TASKGROUP_CANCEL_FINALIZE
  // Disallow calling SpeechAnalyzer finalize* inside a with[Throwing]TaskGroup closure.
  const anyFinalizeMatches = matchesInSlice(
    stripped,
    0,
    stripped.length,
    /\.\s*(?:finalize\s*\(\s*through\s*:|finalizeAndFinish(?:ThroughEndOfInput)?\s*\()/
  );
  for (const fm of anyFinalizeMatches) {
    const pos = fm.index;
    const line = lineNumberAt(src, pos);
    const rawLine = lineTextAt(src, line);
    const allow = parseAllowComment(rawLine, 'SA_TASKGROUP_CANCEL_FINALIZE', nowDate);
    if (allow && allow.valid) continue;

    const chain = ancestorChain(innermostBlockAt(root, pos));
    const tg = chain.find((b) => b.kind === 'taskgroup');
    if (tg) {
      violations.push({
        rule: 'SA_TASKGROUP_CANCEL_FINALIZE',
        file: filePath,
        line,
        code: rawLine.trim(),
        message: 'Calling `SpeechAnalyzer.finalize*()` inside `withTaskGroup` / `withThrowingTaskGroup` cannot enforce a timeout: Apple SpeechAnalyzer finalize ignores Swift Task cancellation, so the task group waits forever for the cancelled child.',
        fix: 'Remove `finalize*()` from the task group and enforce deadlines externally at the process level (e.g. Node `spawnSync(..., { timeout })` or `NotificationTimeoutSeconds`), as documented in eval/baselines/asr/product-asr-mac.swift.',
        allowError: allow && !allow.valid ? allow.why : undefined,
      });
    }
  }

  return violations;
}

function checkSwiftFile(filePath, opts = {}) {
  const src = fs.readFileSync(filePath, 'utf8');
  return checkSwiftSource(src, filePath, opts);
}

function walkSwiftFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name.startsWith('safari-project')) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkSwiftFiles(p));
    else if (ent.isFile() && ent.name.endsWith('.swift')) out.push(p);
  }
  return out;
}

function checkRepo(rootDir = REPO_ROOT, opts = {}) {
  const files = [];
  for (const sub of DEFAULT_SCAN_DIRS) {
    files.push(...walkSwiftFiles(path.join(rootDir, sub)));
  }
  files.sort();
  const violations = [];
  for (const f of files) {
    const rel = path.relative(rootDir, f);
    violations.push(...checkSwiftFile(f, opts).map((v) => ({ ...v, file: rel })));
  }
  return { filesScanned: files.length, violations };
}

function main(argv) {
  const args = argv.slice(2);
  let json = false;
  let fromStdin = false;
  let stdinPath = '<stdin>.swift';
  const explicitFiles = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') json = true;
    else if (a === '--stdin') fromStdin = true;
    else if (a === '--path' && i + 1 < args.length) stdinPath = args[++i];
    else if (!a.startsWith('-')) explicitFiles.push(a);
  }

  let violations = [];
  let filesScanned = 0;

  if (fromStdin) {
    const src = fs.readFileSync(0, 'utf8');
    violations = checkSwiftSource(src, stdinPath);
    filesScanned = 1;
  } else if (explicitFiles.length > 0) {
    for (const f of explicitFiles) {
      violations.push(...checkSwiftFile(f));
      filesScanned++;
    }
  } else {
    const res = checkRepo(REPO_ROOT);
    violations = res.violations;
    filesScanned = res.filesScanned;
  }

  if (json) {
    process.stdout.write(JSON.stringify({ ok: violations.length === 0, filesScanned, violations }, null, 2) + '\n');
  } else if (violations.length === 0) {
    process.stdout.write(`✓ swift-sa-finalize gate: ${filesScanned} Swift file(s) clean\n`);
  } else {
    for (const v of violations) {
      process.stderr.write(
        `✗ [${v.rule}] ${v.file}:${v.line}\n  code: ${v.code}\n  why : ${v.message}\n  fix : ${v.fix}\n` +
        (v.allowError ? `  allow-err: ${v.allowError}\n` : '')
      );
    }
  }

  process.exit(violations.length === 0 ? 0 : 1);
}

if (require.main === module) {
  main(process.argv);
}

module.exports = {
  checkSwiftSource,
  checkSwiftFile,
  checkRepo,
  stripSwiftCommentsAndStrings,
  parseAllowComment,
  walkSwiftFiles,
};
