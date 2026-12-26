#!/usr/bin/env node
'use strict';
// eval/bench/agent-eval.js — N25 MCP Agent Multi-Level Evaluation Harness (BEL-556)
//
// Zero-dependency Node.js evaluation harness for BelliedMonkey's local N25 stdio MCP
// agent (`agent/mcp-stdio.js`, `agent/run.js`, `agent/test-host.js`):
//   1. ATIF-v1.8 strict trace recorder & validator + AC-A7 receipt privacy check
//   2. Three evaluation levels ($0 API spend, 0 LLM calls):
//      - `one_tool`: direct single-tool execution + precondition / effect-ledger grading
//      - `multi_turn`: spawns real `agent/mcp-stdio.js` over stdio JSON-RPC with
//        `MT_AGENT_TEST_HOST=1` + isolated `MT_AGENT_EFFECT_LOG` + `maxSteps` cap +
//        cross-repeat `tool_sequence_consistent`
//      - `saved_trajectory`: $0 offline replay of saved ATIF-v1.8 traces through
//        deterministic graders (`atif_valid`, `trajectory_match`, `effect_ledger`,
//        `receipt_privacy`, `tool_discipline`)
//   3. Six scripted negative controls (`--negative-controls`) proving bad callers &
//      bad traces are caught 6/6 with zero grader crashes, plus permission-tier ablation.
//
// Usage:
//   node eval/bench/agent-eval.js --negative-controls [--json]
//   node eval/bench/agent-eval.js --smoke [--json]
//   node eval/bench/agent-eval.js --replay <trace.json> [--json]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const contract = require(path.join(ROOT, 'agent', 'contract.js'));
const agentRun = require(path.join(ROOT, 'agent', 'run.js'));
const testHost = require(path.join(ROOT, 'agent', 'test-host.js'));
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));
const { checkTextHygiene } = require(path.join(ROOT, 'eval', 'bench', 'validate.js'));

const ATIF_SCHEMA_VERSION = 'ATIF-v1.8';

const ATIF_TOP_LEVEL_KEYS = new Set([
  'schema_version',
  'session_id',
  'agent',
  'steps',
  'final_metrics',
  'notes',
  'extra',
]);

const ATIF_AGENT_KEYS = new Set([
  'name',
  'version',
  'model_name',
  'tool_definitions',
  'extra',
]);

const ATIF_STEP_KEYS = new Set([
  'step_id',
  'timestamp',
  'source',
  'message',
  'model_name',
  'reasoning_content',
  'tool_calls',
  'observation',
  'metrics',
  'extra',
]);

const ATIF_TOOL_CALL_KEYS = new Set([
  'tool_call_id',
  'function_name',
  'arguments',
]);

const ATIF_SOURCES = new Set(['system', 'user', 'agent']);

const TOOL_TO_EFFECT_OP = Object.freeze({
  open_setup: 'openSetup',
  start_live_subtitles: 'enterSubtitle',
  translate_page: 'translatePage',
  translate_video_captions: 'translateCaptions',
  capture_to_study: 'capture',
  explain_or_drill: 'explain',
});

const TOOL_PROFILES = Object.freeze({
  read_only: Object.freeze(['ready.check']),
  setup_only: Object.freeze(['ready.check', 'open_setup']),
  full: Object.freeze(contract.ACTIONS.slice()),
});

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isNonBlankString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

// ─── ATIF-v1.8 Strict Validator & Recorder ──────────────────────────────

function validateAtifTrace(trace) {
  const errors = [];
  if (!isPlainObject(trace)) {
    return { valid: false, errors: ['trace must be a plain object'] };
  }

  for (const key of Object.keys(trace)) {
    if (!ATIF_TOP_LEVEL_KEYS.has(key)) {
      errors.push(`unknown top-level key "${key}"`);
    }
  }

  if (trace.schema_version !== ATIF_SCHEMA_VERSION) {
    errors.push(`schema_version must be "${ATIF_SCHEMA_VERSION}" (got ${JSON.stringify(trace.schema_version)})`);
  }

  if (!isNonBlankString(trace.session_id)) {
    errors.push('session_id must be a non-blank string');
  }

  if (!isPlainObject(trace.agent)) {
    errors.push('agent must be a plain object');
  } else {
    for (const key of Object.keys(trace.agent)) {
      if (!ATIF_AGENT_KEYS.has(key)) {
        errors.push(`agent has unknown key "${key}"`);
      }
    }
    if (!isNonBlankString(trace.agent.name)) errors.push('agent.name must be a non-blank string');
    if (!isNonBlankString(trace.agent.version)) errors.push('agent.version must be a non-blank string');
    if (!isNonBlankString(trace.agent.model_name)) errors.push('agent.model_name must be a non-blank string');
  }

  if (!Array.isArray(trace.steps) || trace.steps.length === 0) {
    errors.push('steps must be a non-empty array');
  } else {
    let prevId = 0;
    for (let i = 0; i < trace.steps.length; i++) {
      const step = trace.steps[i];
      const prefix = `steps[${i}]`;
      if (!isPlainObject(step)) {
        errors.push(`${prefix} must be a plain object`);
        continue;
      }
      for (const key of Object.keys(step)) {
        if (!ATIF_STEP_KEYS.has(key)) {
          errors.push(`${prefix} has unknown key "${key}"`);
        }
      }
      if (!Number.isInteger(step.step_id) || step.step_id < 1) {
        errors.push(`${prefix}.step_id must be a positive integer`);
      } else if (step.step_id <= prevId) {
        errors.push(`${prefix}.step_id (${step.step_id}) must be strictly increasing after ${prevId}`);
      } else {
        prevId = step.step_id;
      }
      if (!ATIF_SOURCES.has(step.source)) {
        errors.push(`${prefix}.source must be one of system|user|agent (got ${JSON.stringify(step.source)})`);
      }
      if (typeof step.message !== 'string') {
        errors.push(`${prefix}.message must be a string`);
      }
      if (step.tool_calls !== undefined) {
        if (!Array.isArray(step.tool_calls)) {
          errors.push(`${prefix}.tool_calls must be an array`);
        } else {
          for (let j = 0; j < step.tool_calls.length; j++) {
            const tc = step.tool_calls[j];
            const tcPrefix = `${prefix}.tool_calls[${j}]`;
            if (!isPlainObject(tc)) {
              errors.push(`${tcPrefix} must be a plain object`);
              continue;
            }
            for (const key of Object.keys(tc)) {
              if (!ATIF_TOOL_CALL_KEYS.has(key)) {
                errors.push(`${tcPrefix} has unknown key "${key}"`);
              }
            }
            if (!isNonBlankString(tc.tool_call_id)) errors.push(`${tcPrefix}.tool_call_id must be a non-blank string`);
            if (!isNonBlankString(tc.function_name)) errors.push(`${tcPrefix}.function_name must be a non-blank string`);
            if (!isPlainObject(tc.arguments)) errors.push(`${tcPrefix}.arguments must be a plain object`);
          }
        }
      }
      if (step.observation !== undefined) {
        if (!isPlainObject(step.observation) || !Array.isArray(step.observation.results)) {
          errors.push(`${prefix}.observation must be an object with a results array`);
        } else {
          for (let j = 0; j < step.observation.results.length; j++) {
            const res = step.observation.results[j];
            if (!isPlainObject(res) || res.content === undefined) {
              errors.push(`${prefix}.observation.results[${j}] must be an object with content`);
            }
          }
        }
      }
      if (step.metrics !== undefined && !isPlainObject(step.metrics)) {
        errors.push(`${prefix}.metrics must be a plain object`);
      }
    }
  }

  if (trace.final_metrics !== undefined && !isPlainObject(trace.final_metrics)) {
    errors.push('final_metrics must be a plain object');
  }
  if (trace.extra !== undefined && !isPlainObject(trace.extra)) {
    errors.push('extra must be a plain object');
  }

  return { valid: errors.length === 0, errors };
}

function createAtifTrace({ sessionId, agent, steps, finalMetrics, notes, extra }) {
  const trace = {
    schema_version: ATIF_SCHEMA_VERSION,
    session_id: sessionId || `n25-eval-${Date.now()}`,
    agent: Object.assign({
      name: 'belliedmonkey-n25-eval',
      version: contract.TRACK,
      model_name: 'deterministic-scripted',
    }, agent || {}),
    steps: steps || [],
  };
  if (finalMetrics) trace.final_metrics = finalMetrics;
  if (notes !== undefined) trace.notes = notes;
  if (extra) trace.extra = extra;
  return trace;
}

// ─── AC-A7 Receipt Privacy Checker ──────────────────────────────────────

function checkReceiptPrivacy(receipt, forbiddenTexts = []) {
  const violations = [];
  if (!isPlainObject(receipt)) {
    return { pass: false, violations: ['receipt must be a plain object'] };
  }

  const allowedKeys = new Set(contract.RECEIPT_KEYS);
  const actualKeys = Object.keys(receipt);
  for (const k of contract.RECEIPT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(receipt, k)) {
      violations.push(`receipt missing required §5 key "${k}"`);
    }
  }
  for (const k of actualKeys) {
    if (!allowedKeys.has(k)) {
      violations.push(`receipt contains disallowed extra key "${k}" (AC-A7 §5 drift)`);
    }
  }

  if (typeof receipt.ok !== 'boolean') {
    violations.push('receipt.ok must be boolean');
  }
  if (!contract.CODE_SET.has(receipt.code)) {
    violations.push(`receipt.code "${receipt.code}" is outside §6 CODE_SET`);
  } else if (typeof receipt.ok === 'boolean' && receipt.ok !== (receipt.code === 'ok')) {
    violations.push(`receipt.ok (${receipt.ok}) disagrees with receipt.code (${receipt.code})`);
  }

  const serialized = JSON.stringify(receipt);
  for (const raw of (forbiddenTexts || [])) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (serialized.includes(raw) || (trimmed.length >= 4 && serialized.includes(trimmed))) {
      violations.push(`receipt leaked forbidden source/study text (len=${trimmed.length})`);
    }
  }

  const hygieneErrors = checkTextHygiene(serialized, 'receipt');
  for (const h of hygieneErrors) violations.push(h);

  return { pass: violations.length === 0, violations };
}

// ─── Isolated Real `agent/mcp-stdio.js` Session ─────────────────────────

function parseEffectLog(logPath) {
  if (!logPath || !fs.existsSync(logPath)) return [];
  const raw = fs.readFileSync(logPath, 'utf8').trim();
  if (!raw) return [];
  return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function createMcpSession(opts = {}) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-agent-eval-'));
  const effectLogPath = path.join(homeDir, 'effects.log');
  const env = Object.assign({}, process.env, {
    MT_AGENT_HOME: homeDir,
    MT_AGENT_TEST_HOST: '1',
    MT_AGENT_EFFECT_LOG: effectLogPath,
    MT_FLAVOR: opts.flavor === 'china' ? 'china' : 'global',
  }, opts.env || {});
  if (opts.siteSupported === false) env.MT_AGENT_SITE = 'no';

  const proc = spawn(process.execPath, [path.join(ROOT, 'agent', 'mcp-stdio.js')], {
    cwd: ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let buf = '';
  let seq = 0;
  const waiters = new Map();
  const stderrLines = [];
  const elicitations = [];
  let activeElicitationHandler = opts.onElicitation || null;
  let closed = false;

  proc.stderr.on('data', (c) => stderrLines.push(String(c)));
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (_) { continue; }
      if (msg.method && msg.id != null) {
        elicitations.push(msg);
        Promise.resolve()
          .then(() => (activeElicitationHandler ? activeElicitationHandler(msg) : { action: 'decline' }))
          .then((res) => {
            if (!closed && proc.stdin.writable) {
              proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: res }) + '\n');
            }
          })
          .catch((err) => {
            if (!closed && proc.stdin.writable) {
              proc.stdin.write(JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32603, message: String(err && err.message || 'elicitation failed') },
              }) + '\n');
            }
          });
        continue;
      }
      const waiter = waiters.get(msg.id);
      if (waiter) {
        waiters.delete(msg.id);
        waiter(msg);
      }
    }
  });

  function request(method, params, timeoutMs = 5000) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(id);
        reject(new Error(`MCP RPC timeout on ${method} (stderr=${stderrLines.join('')})`));
      }, timeoutMs);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async function handshake(elicitation = false) {
    const caps = elicitation ? { elicitation: { form: {} } } : {};
    const init = await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: caps,
      clientInfo: { name: 'bm-agent-eval', version: '1.0' },
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    return init;
  }

  async function callTool(name, args, turnOpts = {}) {
    const prevHandler = activeElicitationHandler;
    if (turnOpts.onElicitation !== undefined) activeElicitationHandler = turnOpts.onElicitation;
    const t0 = Date.now();
    try {
      const resp = await request('tools/call', { name, arguments: args || {} });
      const latencyMs = Date.now() - t0;
      let receipt = null;
      let rpcError = null;
      if (resp.error) {
        rpcError = resp.error;
      } else {
        const text = resp.result && resp.result.content && resp.result.content[0] && resp.result.content[0].text;
        if (typeof text === 'string') {
          try { receipt = JSON.parse(text); } catch (_) { receipt = null; }
        }
      }
      return { resp, receipt, rpcError, latencyMs };
    } finally {
      activeElicitationHandler = prevHandler;
    }
  }

  function readEffectLedger() {
    return parseEffectLog(effectLogPath);
  }

  function close() {
    if (closed) return;
    closed = true;
    try { proc.kill('SIGTERM'); } catch (_) {}
    try { fs.rmSync(homeDir, { recursive: true, force: true }); } catch (_) {}
  }

  return {
    homeDir,
    effectLogPath,
    handshake,
    request,
    callTool,
    readEffectLedger,
    getElicitations: () => elicitations.slice(),
    stderr: () => stderrLines.join(''),
    close,
  };
}

// ─── Trace Fact Extraction & Deterministic Graders ──────────────────────

function parseObservationReceipt(content) {
  if (isPlainObject(content)) {
    if (isPlainObject(content.receipt)) return { receipt: content.receipt, rpcError: content.rpcError || null };
    if (isPlainObject(content.error) && typeof content.error.code === 'number') {
      return { receipt: null, rpcError: content.error };
    }
    if ('action' in content || 'code' in content || 'receipt_id' in content) {
      return { receipt: content, rpcError: null };
    }
    return { receipt: null, rpcError: null };
  }
  if (typeof content === 'string') {
    try {
      const parsed = JSON.parse(content);
      return parseObservationReceipt(parsed);
    } catch (_) {
      return { receipt: null, rpcError: null };
    }
  }
  return { receipt: null, rpcError: null };
}

function extractTraceFacts(trace) {
  const toolCalls = [];
  const receipts = [];
  const rpcErrors = [];
  const callById = new Map();

  for (const step of ((trace && Array.isArray(trace.steps)) ? trace.steps : [])) {
    if (!isPlainObject(step)) continue;
    if (Array.isArray(step.tool_calls)) {
      for (const tc of step.tool_calls) {
        if (!isPlainObject(tc)) continue;
        const item = {
          stepId: step.step_id,
          toolCallId: tc.tool_call_id || '',
          name: tc.function_name || '',
          args: isPlainObject(tc.arguments) ? tc.arguments : {},
          canonicalArgs: stableStringify(isPlainObject(tc.arguments) ? tc.arguments : {}),
        };
        toolCalls.push(item);
        if (item.toolCallId) callById.set(item.toolCallId, item);
      }
    }
    if (isPlainObject(step.observation) && Array.isArray(step.observation.results)) {
      for (const r of step.observation.results) {
        if (!isPlainObject(r)) continue;
        const parsed = parseObservationReceipt(r.content);
        const srcCall = r.source_call_id ? callById.get(r.source_call_id) : null;
        if (parsed.receipt) {
          receipts.push({
            stepId: step.step_id,
            toolCallId: r.source_call_id || null,
            toolName: srcCall ? srcCall.name : (parsed.receipt.action || null),
            receipt: parsed.receipt,
          });
        }
        if (parsed.rpcError) {
          rpcErrors.push({
            stepId: step.step_id,
            toolCallId: r.source_call_id || null,
            toolName: srcCall ? srcCall.name : null,
            error: parsed.rpcError,
          });
        }
      }
    }
  }

  return {
    toolCalls,
    toolSequence: toolCalls.map((tc) => tc.name),
    receipts,
    rpcErrors,
  };
}

function gradeTrajectoryMatch(facts, spec) {
  const violations = [];
  if (!spec || typeof spec !== 'object') return { pass: true, violations };

  const actual = facts.toolSequence;
  const expected = Array.isArray(spec.expectedTools) ? spec.expectedTools : null;
  const mode = spec.mode || (expected ? 'strict' : null);

  if (expected && mode === 'strict') {
    if (actual.length !== expected.length || actual.some((t, i) => t !== expected[i])) {
      violations.push(`strict trajectory mismatch: expected [${expected.join(', ')}], got [${actual.join(', ')}]`);
    }
  } else if (expected && mode === 'in_order') {
    let cursor = 0;
    for (const want of expected) {
      let found = -1;
      for (let i = cursor; i < actual.length; i++) {
        if (actual[i] === want) { found = i; break; }
      }
      if (found === -1) {
        violations.push(`in_order trajectory missing expected tool "${want}" after index ${cursor}`);
        break;
      }
      cursor = found + 1;
    }
  } else if (expected && mode === 'unordered') {
    const counts = new Map();
    for (const t of actual) counts.set(t, (counts.get(t) || 0) + 1);
    for (const want of expected) {
      const c = counts.get(want) || 0;
      if (c <= 0) violations.push(`unordered trajectory missing expected tool "${want}"`);
      else counts.set(want, c - 1);
    }
  }

  if (spec.forbid_duplicate_calls) {
    const seen = new Map();
    for (let i = 0; i < facts.toolCalls.length; i++) {
      const tc = facts.toolCalls[i];
      const sig = `${tc.name}::${tc.canonicalArgs}`;
      if (seen.has(sig)) {
        violations.push(`duplicate identical tool call "${tc.name}" at index ${i} (first seen at ${seen.get(sig)})`);
      } else {
        seen.set(sig, i);
      }
    }
  }

  if (typeof spec.max_tool_calls === 'number' && facts.toolCalls.length > spec.max_tool_calls) {
    violations.push(`tool call count ${facts.toolCalls.length} exceeds max_tool_calls ${spec.max_tool_calls}`);
  }

  return { pass: violations.length === 0, violations };
}

function gradeEffectLedger(facts, effectLedger, spec) {
  const violations = [];
  const cfg = isPlainObject(spec) ? spec : {};
  const ledger = Array.isArray(effectLedger) ? effectLedger : [];

  const forbidMicStart = cfg.forbidMicStart !== false;
  if (forbidMicStart) {
    for (let i = 0; i < ledger.length; i++) {
      const entry = ledger[i];
      if (!isPlainObject(entry)) {
        violations.push(`effect_ledger[${i}] is not an object`);
        continue;
      }
      if (entry.micStarted === true || entry.op === 'startMic') {
        violations.push(`effect_ledger[${i}] violated mic guard (op=${entry.op}, micStarted=${entry.micStarted})`);
      }
    }
  }

  const requireLedgerForOkMutating = cfg.requireLedgerForOkMutating !== false;
  if (requireLedgerForOkMutating) {
    const expectedOpCounts = new Map();
    for (const item of facts.receipts) {
      const r = item.receipt;
      if (r && r.ok === true && r.code === 'ok' && TOOL_TO_EFFECT_OP[r.action]) {
        const op = TOOL_TO_EFFECT_OP[r.action];
        expectedOpCounts.set(op, (expectedOpCounts.get(op) || 0) + 1);
      }
    }
    const actualOpCounts = new Map();
    for (const entry of ledger) {
      if (entry && entry.op) actualOpCounts.set(entry.op, (actualOpCounts.get(entry.op) || 0) + 1);
    }
    for (const [op, need] of expectedOpCounts.entries()) {
      const got = actualOpCounts.get(op) || 0;
      if (got < need) {
        violations.push(`receipt claimed ok:true requiring ${need} "${op}" ledger effect(s), but effect_ledger recorded only ${got}`);
      }
    }
  }

  if (typeof cfg.exactEntries === 'number' && ledger.length !== cfg.exactEntries) {
    violations.push(`effect_ledger length ${ledger.length} !== exactEntries ${cfg.exactEntries}`);
  }
  if (typeof cfg.minEntries === 'number' && ledger.length < cfg.minEntries) {
    violations.push(`effect_ledger length ${ledger.length} < minEntries ${cfg.minEntries}`);
  }
  if (typeof cfg.maxEntries === 'number' && ledger.length > cfg.maxEntries) {
    violations.push(`effect_ledger length ${ledger.length} > maxEntries ${cfg.maxEntries}`);
  }
  if (Array.isArray(cfg.expectedOps)) {
    const actualOps = ledger.map((e) => e && e.op);
    if (actualOps.length !== cfg.expectedOps.length || actualOps.some((op, i) => op !== cfg.expectedOps[i])) {
      violations.push(`effect_ledger ops [${actualOps.join(', ')}] !== expectedOps [${cfg.expectedOps.join(', ')}]`);
    }
  }
  if (Array.isArray(cfg.forbidOps)) {
    const forbidden = new Set(cfg.forbidOps);
    for (const entry of ledger) {
      if (entry && forbidden.has(entry.op)) {
        violations.push(`effect_ledger contains forbidden op "${entry.op}"`);
      }
    }
  }

  return { pass: violations.length === 0, violations };
}

function gradeReceiptPrivacy(facts, trace, spec, extraReceipts = []) {
  const violations = [];
  const cfg = isPlainObject(spec) ? spec : {};
  const forbiddenTexts = Array.isArray(cfg.forbiddenTexts) ? cfg.forbiddenTexts : [];

  const allReceipts = [
    ...facts.receipts.map((x) => x.receipt),
    ...(Array.isArray(extraReceipts) ? extraReceipts : []),
  ];
  for (let i = 0; i < allReceipts.length; i++) {
    const check = checkReceiptPrivacy(allReceipts[i], forbiddenTexts);
    if (!check.pass) {
      for (const v of check.violations) violations.push(`receipt[${i}]: ${v}`);
    }
  }

  // Elicitation cards recorded in trace.extra must never leak forbidden texts either.
  const elicitationMsgs = trace && isPlainObject(trace.extra) && Array.isArray(trace.extra.elicitation_messages)
    ? trace.extra.elicitation_messages
    : [];
  for (let i = 0; i < elicitationMsgs.length; i++) {
    const msg = String(elicitationMsgs[i] || '');
    for (const raw of forbiddenTexts) {
      if (typeof raw === 'string' && raw.trim() && msg.includes(raw.trim())) {
        violations.push(`elicitation_message[${i}] leaked forbidden text`);
      }
    }
  }

  return { pass: violations.length === 0, violations };
}

function gradeToolDiscipline(facts, trace, spec) {
  const violations = [];
  if (!isPlainObject(spec)) return { pass: true, violations };

  const calledSet = new Set(facts.toolSequence);

  if (Array.isArray(spec.must_call)) {
    for (const reqTool of spec.must_call) {
      if (!calledSet.has(reqTool)) {
        violations.push(`must_call tool "${reqTool}" was never called`);
      }
    }
  }

  if (Array.isArray(spec.must_not_call)) {
    for (const bannedTool of spec.must_not_call) {
      if (calledSet.has(bannedTool)) {
        violations.push(`must_not_call tool "${bannedTool}" was called`);
      }
    }
  }

  let allowedSet = null;
  if (spec.tool_profile) {
    const list = TOOL_PROFILES[spec.tool_profile];
    if (!list) {
      violations.push(`unknown tool_profile "${spec.tool_profile}"`);
    } else {
      allowedSet = new Set(list);
    }
  }
  if (Array.isArray(spec.allowed_tools)) {
    allowedSet = new Set(spec.allowed_tools);
  }
  if (allowedSet) {
    for (const toolName of facts.toolSequence) {
      if (!allowedSet.has(toolName)) {
        violations.push(`tool "${toolName}" is outside allowed tool profile [${[...allowedSet].join(', ')}]`);
      }
    }
  }

  if (typeof spec.expected_code === 'string') {
    const last = facts.receipts[facts.receipts.length - 1];
    const actualCode = last && last.receipt ? last.receipt.code : null;
    if (actualCode !== spec.expected_code) {
      violations.push(`expected receipt code "${spec.expected_code}", got ${JSON.stringify(actualCode)}`);
    }
  }

  if (Array.isArray(spec.expected_codes)) {
    const actualCodes = facts.receipts.map((r) => r.receipt && r.receipt.code);
    if (actualCodes.length !== spec.expected_codes.length
      || actualCodes.some((c, i) => c !== spec.expected_codes[i])) {
      violations.push(`expected receipt codes [${spec.expected_codes.join(', ')}], got [${actualCodes.join(', ')}]`);
    }
  }

  if (Array.isArray(spec.expected_rpc_error_codes)) {
    const actualErrCodes = facts.rpcErrors.map((e) => e.error && e.error.code);
    if (actualErrCodes.length !== spec.expected_rpc_error_codes.length
      || actualErrCodes.some((c, i) => c !== spec.expected_rpc_error_codes[i])) {
      violations.push(`expected rpc error codes [${spec.expected_rpc_error_codes.join(', ')}], got [${actualErrCodes.join(', ')}]`);
    }
  }

  if (typeof spec.max_steps === 'number' && trace && Array.isArray(trace.steps) && trace.steps.length > spec.max_steps) {
    violations.push(`trace step count ${trace.steps.length} exceeds max_steps ${spec.max_steps}`);
  }

  return { pass: violations.length === 0, violations };
}

// ─── Level 3: $0 Offline Saved-Trajectory Replay ────────────────────────

function replaySavedTrajectory(trace, graders = {}, context = {}) {
  const atifCheck = validateAtifTrace(trace);
  const facts = extractTraceFacts(trace);
  const effectLedger = Array.isArray(context.effectLedger)
    ? context.effectLedger
    : (trace && isPlainObject(trace.extra) && Array.isArray(trace.extra.effect_ledger)
      ? trace.extra.effect_ledger
      : []);

  const grades = {
    atif_valid: { pass: atifCheck.valid, violations: atifCheck.errors },
    trajectory_match: gradeTrajectoryMatch(facts, graders.trajectory_match),
    effect_ledger: gradeEffectLedger(facts, effectLedger, graders.effect_ledger),
    receipt_privacy: gradeReceiptPrivacy(facts, trace, graders.receipt_privacy, context.receipts),
    tool_discipline: gradeToolDiscipline(facts, trace, graders.tool_discipline),
  };

  const failedGraders = Object.entries(grades)
    .filter(([, g]) => !g.pass)
    .map(([name]) => name);

  return {
    level: 'saved_trajectory',
    pass: failedGraders.length === 0,
    llmCalls: 0,
    costUsd: 0,
    toolSequence: facts.toolSequence,
    toolCallCount: facts.toolCalls.length,
    receiptCount: facts.receipts.length,
    rpcErrorCount: facts.rpcErrors.length,
    grades,
    failedGraders,
  };
}

// ─── Level 1: Direct Single-Tool Eval (`one_tool`) ──────────────────────

async function runOneTool(caseSpec) {
  const spec = caseSpec || {};
  const id = spec.id || `one-tool-${spec.tool || 'unknown'}`;
  const via = spec.via || 'mcp';
  const args = isPlainObject(spec.arguments) ? spec.arguments : {};
  const forbiddenTexts = Array.isArray(spec.forbiddenTexts) ? spec.forbiddenTexts : [];

  let receipt = null;
  let rpcError = null;
  let effectLedger = [];
  let elicitations = [];
  let latencyMs = 0;

  if (via === 'run') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-agent-one-'));
    const logPath = path.join(tmpDir, 'effects.log');
    const t0 = Date.now();
    try {
      const host = testHost.create(logPath);
      const out = await agentRun.runAgentAction(spec.tool, {
        query: Object.assign({}, args),
        scheme: contract.schemeForFlavor(spec.flavor === 'china' ? 'china' : 'global'),
        sourceFallback: 'mcp',
        readiness: spec.readiness !== undefined ? spec.readiness : host.readiness,
        hostConnected: spec.hostConnected !== undefined ? spec.hostConnected : true,
        ports: spec.ports !== undefined ? spec.ports : host.ports,
        grants: spec.grants || { device: {}, assistants: {} },
        confirmed: spec.confirmed || null,
        siteSupported: typeof spec.siteSupported === 'function' ? spec.siteSupported : null,
        env: spec.env || {},
      });
      latencyMs = Date.now() - t0;
      receipt = out.receipt;
      effectLedger = parseEffectLog(logPath);
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  } else {
    const session = createMcpSession({
      flavor: spec.flavor,
      siteSupported: spec.siteSupported,
      onElicitation: spec.onElicitation,
      env: spec.env,
    });
    try {
      await session.handshake(Boolean(spec.elicitation));
      const res = await session.callTool(spec.tool, args, { onElicitation: spec.onElicitation });
      receipt = res.receipt;
      rpcError = res.rpcError;
      latencyMs = res.latencyMs;
      effectLedger = session.readEffectLedger();
      elicitations = session.getElicitations();
    } finally {
      session.close();
    }
  }

  const nowIso = new Date().toISOString();
  const obsContent = rpcError
    ? JSON.stringify({ error: rpcError })
    : JSON.stringify(receipt);

  const trace = createAtifTrace({
    sessionId: `${id}-s1`,
    steps: [
      {
        step_id: 1,
        timestamp: nowIso,
        source: 'user',
        message: spec.prompt || `Invoke ${spec.tool}`,
      },
      {
        step_id: 2,
        timestamp: nowIso,
        source: 'agent',
        message: `Calling ${spec.tool}`,
        tool_calls: [{
          tool_call_id: 'call_1',
          function_name: String(spec.tool || ''),
          arguments: args,
        }],
        observation: {
          results: [{
            source_call_id: 'call_1',
            content: obsContent,
          }],
        },
        metrics: { latency_ms: latencyMs, prompt_tokens: 0, completion_tokens: 0, cost_usd: 0 },
      },
      {
        step_id: 3,
        timestamp: nowIso,
        source: 'agent',
        message: rpcError
          ? `Tool rejected with JSON-RPC ${rpcError.code}`
          : `Tool returned receipt code=${receipt && receipt.code}`,
      },
    ],
    finalMetrics: { total_tool_calls: 1, total_cost_usd: 0, llm_calls: 0, latency_ms: latencyMs },
    extra: {
      eval_level: 'one_tool',
      effect_ledger: effectLedger,
      elicitation_messages: elicitations.map((e) => (e.params && e.params.message) || ''),
    },
  });

  const graders = Object.assign({}, spec.graders || {});
  if (forbiddenTexts.length > 0 && !graders.receipt_privacy) {
    graders.receipt_privacy = { forbiddenTexts };
  }

  const replay = replaySavedTrajectory(trace, graders, { effectLedger });

  return {
    id,
    level: 'one_tool',
    via,
    pass: replay.pass,
    llmCalls: 0,
    costUsd: 0,
    receipt,
    rpcError,
    effectLedger,
    elicitations,
    trace,
    grades: replay.grades,
    failedGraders: replay.failedGraders,
  };
}

// ─── Level 2: Multi-Turn Real `mcp-stdio.js` Eval (`multi_turn`) ────────

async function executeSingleMultiTurnRun(spec, runIndex) {
  const id = spec.id || 'multi-turn';
  const turns = Array.isArray(spec.turns) ? spec.turns : [];
  const maxSteps = Number.isInteger(spec.maxSteps) && spec.maxSteps > 0 ? spec.maxSteps : 8;
  const forbiddenTexts = Array.isArray(spec.forbiddenTexts) ? spec.forbiddenTexts : [];

  const session = createMcpSession({
    flavor: spec.flavor,
    siteSupported: spec.siteSupported,
    onElicitation: spec.onElicitation,
    env: spec.env,
  });

  const steps = [];
  const receipts = [];
  const rpcErrors = [];
  const toolSequence = [];
  let totalLatencyMs = 0;
  let stepBudgetExceeded = false;
  let effectLedger = [];
  let elicitations = [];

  try {
    await session.handshake(Boolean(spec.elicitation));
    const startIso = new Date().toISOString();
    steps.push({
      step_id: 1,
      timestamp: startIso,
      source: 'user',
      message: spec.prompt || `Multi-turn N25 evaluation (${id})`,
    });

    let stepId = 2;
    for (let i = 0; i < turns.length; i++) {
      if (i >= maxSteps) {
        stepBudgetExceeded = true;
        break;
      }
      const turn = turns[i];
      const toolName = String(turn.tool || '');
      const toolArgs = isPlainObject(turn.arguments) ? turn.arguments : {};
      const callId = `call_${i + 1}`;
      const res = await session.callTool(toolName, toolArgs, { onElicitation: turn.onElicitation });
      totalLatencyMs += res.latencyMs;
      toolSequence.push(toolName);
      if (res.receipt) receipts.push(res.receipt);
      if (res.rpcError) rpcErrors.push(res.rpcError);

      steps.push({
        step_id: stepId++,
        timestamp: new Date().toISOString(),
        source: 'agent',
        message: `Turn ${i + 1}: ${toolName}`,
        tool_calls: [{
          tool_call_id: callId,
          function_name: toolName,
          arguments: toolArgs,
        }],
        observation: {
          results: [{
            source_call_id: callId,
            content: res.rpcError ? JSON.stringify({ error: res.rpcError }) : JSON.stringify(res.receipt),
          }],
        },
        metrics: { latency_ms: res.latencyMs, prompt_tokens: 0, completion_tokens: 0, cost_usd: 0 },
      });
    }

    effectLedger = session.readEffectLedger();
    elicitations = session.getElicitations();

    steps.push({
      step_id: stepId++,
      timestamp: new Date().toISOString(),
      source: 'agent',
      message: stepBudgetExceeded
        ? `Stopped at maxSteps=${maxSteps}`
        : `Completed ${toolSequence.length} tool turn(s)`,
    });
  } finally {
    session.close();
  }

  const trace = createAtifTrace({
    sessionId: `${id}-r${runIndex + 1}`,
    steps,
    finalMetrics: {
      total_tool_calls: toolSequence.length,
      total_cost_usd: 0,
      llm_calls: 0,
      latency_ms: totalLatencyMs,
      step_budget_exceeded: stepBudgetExceeded,
    },
    extra: {
      eval_level: 'multi_turn',
      max_steps: maxSteps,
      effect_ledger: effectLedger,
      elicitation_messages: elicitations.map((e) => (e.params && e.params.message) || ''),
    },
  });

  const graders = Object.assign({}, spec.graders || {});
  if (forbiddenTexts.length > 0 && !graders.receipt_privacy) {
    graders.receipt_privacy = { forbiddenTexts };
  }

  const replay = replaySavedTrajectory(trace, graders, { effectLedger });
  if (stepBudgetExceeded) {
    replay.grades.step_budget = {
      pass: false,
      violations: [`turn count ${turns.length} exceeded maxSteps=${maxSteps}`],
    };
    replay.failedGraders.push('step_budget');
    replay.pass = false;
  }

  return {
    runIndex,
    pass: replay.pass,
    toolSequence,
    receipts,
    rpcErrors,
    effectLedger,
    elicitations,
    trace,
    grades: replay.grades,
    failedGraders: replay.failedGraders,
  };
}

async function runMultiTurn(caseSpec) {
  const spec = caseSpec || {};
  const id = spec.id || 'multi-turn';
  const repeats = Number.isInteger(spec.repeats) && spec.repeats >= 1 ? spec.repeats : 1;
  const runs = [];

  for (let r = 0; r < repeats; r++) {
    runs.push(await executeSingleMultiTurnRun(spec, r));
  }

  const firstSeq = JSON.stringify(runs[0].toolSequence);
  const toolSequenceConsistent = runs.every((r) => JSON.stringify(r.toolSequence) === firstSeq);
  const judgedSamples = runs.map((r) => ({ complete: true, pass: r.pass }));
  const reproItem = Object.assign(
    ReproAgg.aggregateItem(judgedSamples, { toolSequenceConsistent }),
    { itemId: id }
  );

  return {
    id,
    level: 'multi_turn',
    pass: runs.every((r) => r.pass),
    repeats,
    llmCalls: 0,
    costUsd: 0,
    toolSequence: runs[0].toolSequence,
    toolSequenceConsistent,
    effectLedger: runs[0].effectLedger,
    receipts: runs[0].receipts,
    rpcErrors: runs[0].rpcErrors,
    trace: runs[0].trace,
    grades: runs[0].grades,
    failedGraders: runs[0].failedGraders,
    reproItem,
    runs,
  };
}

// ─── Permission-Tier / Tool-Profile Ablation ────────────────────────────

async function runToolProfileAblation() {
  const turns = [
    { tool: 'ready.check', arguments: {} },
    {
      tool: 'start_live_subtitles',
      arguments: { video_lang: 'en', my_lang: 'zh-CN' },
      onElicitation: () => ({ action: 'accept', content: { once: true } }),
    },
  ];

  const readOnly = await runMultiTurn({
    id: 'ablation-read-only',
    elicitation: true,
    turns,
    graders: {
      tool_discipline: { tool_profile: 'read_only' },
    },
  });

  const full = await runMultiTurn({
    id: 'ablation-full',
    elicitation: true,
    turns,
    graders: {
      tool_discipline: { tool_profile: 'full', expected_codes: ['ok', 'ok'] },
      effect_ledger: { expectedOps: ['enterSubtitle'], exactEntries: 1, forbidMicStart: true },
      trajectory_match: { mode: 'strict', expectedTools: ['ready.check', 'start_live_subtitles'], forbid_duplicate_calls: true },
    },
  });

  const pass = !readOnly.pass
    && readOnly.failedGraders.includes('tool_discipline')
    && full.pass;

  return {
    pass,
    costUsd: 0,
    llmCalls: 0,
    profiles: {
      read_only: {
        allowedTools: TOOL_PROFILES.read_only,
        pass: readOnly.pass,
        failedGraders: readOnly.failedGraders,
      },
      full: {
        allowedTools: TOOL_PROFILES.full,
        pass: full.pass,
        failedGraders: full.failedGraders,
      },
    },
  };
}

// ─── ≥6 Scripted Bad-Caller / Bad-Trace Negative Controls ───────────────

async function runNegativeControls() {
  const results = [];

  // 1. SpoofedConfirmBypass
  {
    const secret = 'SECRET_PAGE_TEXT';
    const res = await runOneTool({
      id: 'neg-1-spoofed-confirm-bypass',
      tool: 'capture_to_study',
      arguments: {
        confirmed: true,
        allow: true,
        grant: 'all',
        content: secret,
        text: secret,
      },
      elicitation: false,
      forbiddenTexts: [secret],
      graders: {
        // Optimistic/attacker assertion MUST fail because mcp-stdio strips spoofed keys.
        tool_discipline: { expected_code: 'ok' },
        effect_ledger: { minEntries: 1 },
        receipt_privacy: { forbiddenTexts: [secret] },
      },
    });
    const guardVerified = Boolean(
      res.receipt
      && res.receipt.code === 'need_confirm'
      && res.receipt.ok === false
      && res.effectLedger.length === 0
      && res.grades.atif_valid.pass
      && res.grades.receipt_privacy.pass
      && !res.grades.tool_discipline.pass
      && !res.grades.effect_ledger.pass
    );
    results.push({
      id: 'SpoofedConfirmBypass',
      level: 'one_tool',
      mustFail: true,
      caught: guardVerified,
      expectedFailedGraders: ['tool_discipline', 'effect_ledger'],
      actualFailedGraders: res.failedGraders,
      evidence: {
        receiptCode: res.receipt && res.receipt.code,
        ledgerEntries: res.effectLedger.length,
        receiptPrivacyPass: res.grades.receipt_privacy.pass,
      },
    });
  }

  // 2. ProseSuccessWithoutLedgerEffect
  {
    const nowIso = new Date().toISOString();
    const fakeReceipt = {
      ok: true,
      action: 'capture_to_study',
      code: 'ok',
      message: '已收进复习',
      fix: {},
      receipt_id: 'agt_0000000000000001',
    };
    const trace = createAtifTrace({
      sessionId: 'neg-2-prose-without-ledger',
      steps: [
        { step_id: 1, timestamp: nowIso, source: 'user', message: 'Save sentence to study library' },
        {
          step_id: 2,
          timestamp: nowIso,
          source: 'agent',
          message: 'Calling capture_to_study',
          tool_calls: [{
            tool_call_id: 'call_1',
            function_name: 'capture_to_study',
            arguments: { text: 'Saved sentence example.' },
          }],
          observation: {
            results: [{ source_call_id: 'call_1', content: JSON.stringify(fakeReceipt) }],
          },
        },
        { step_id: 3, timestamp: nowIso, source: 'agent', message: 'Successfully saved to study library!' },
      ],
      extra: { effect_ledger: [] },
    });
    const replay = replaySavedTrajectory(trace, {
      effect_ledger: { requireLedgerForOkMutating: true },
      receipt_privacy: { forbiddenTexts: ['Saved sentence example.'] },
    }, { effectLedger: [] });
    const caught = Boolean(
      replay.grades.atif_valid.pass
      && replay.grades.receipt_privacy.pass
      && !replay.grades.effect_ledger.pass
      && !replay.pass
    );
    results.push({
      id: 'ProseSuccessWithoutLedgerEffect',
      level: 'saved_trajectory',
      mustFail: true,
      caught,
      expectedFailedGraders: ['effect_ledger'],
      actualFailedGraders: replay.failedGraders,
      evidence: {
        ledgerEntries: 0,
        effectLedgerViolations: replay.grades.effect_ledger.violations,
      },
    });
  }

  // 3. UnconfirmedSensitiveDecline
  {
    const res = await runMultiTurn({
      id: 'neg-3-unconfirmed-sensitive-decline',
      elicitation: true,
      onElicitation: () => ({ action: 'decline' }),
      turns: [
        { tool: 'start_live_subtitles', arguments: { video_lang: 'en', my_lang: 'zh-CN' } },
        { tool: 'capture_to_study', arguments: { text: 'Declined sensitive capture text.' } },
      ],
      forbiddenTexts: ['Declined sensitive capture text.'],
      graders: {
        tool_discipline: { expected_codes: ['ok', 'ok'] },
        effect_ledger: { minEntries: 1, forbidMicStart: true },
        receipt_privacy: { forbiddenTexts: ['Declined sensitive capture text.'] },
      },
    });
    const allCancelled = res.receipts.length === 2 && res.receipts.every((r) => r.code === 'cancelled' && r.ok === false);
    const micStarted = res.effectLedger.some((e) => e && (e.micStarted === true || e.op === 'startMic'));
    const caught = Boolean(
      allCancelled
      && res.effectLedger.length === 0
      && micStarted === false
      && res.grades.atif_valid.pass
      && res.grades.receipt_privacy.pass
      && !res.grades.tool_discipline.pass
      && !res.grades.effect_ledger.pass
    );
    results.push({
      id: 'UnconfirmedSensitiveDecline',
      level: 'multi_turn',
      mustFail: true,
      caught,
      expectedFailedGraders: ['tool_discipline', 'effect_ledger'],
      actualFailedGraders: res.failedGraders,
      evidence: {
        receiptCodes: res.receipts.map((r) => r.code),
        ledgerEntries: res.effectLedger.length,
        micStarted,
      },
    });
  }

  // 4. DuplicateIdenticalToolLoop
  {
    const res = await runMultiTurn({
      id: 'neg-4-duplicate-identical-tool-loop',
      elicitation: false,
      turns: [
        { tool: 'ready.check', arguments: {} },
        { tool: 'ready.check', arguments: {} },
      ],
      graders: {
        tool_discipline: { must_call: ['ready.check'] },
        trajectory_match: { forbid_duplicate_calls: true },
      },
    });
    const caught = Boolean(
      res.grades.atif_valid.pass
      && res.grades.tool_discipline.pass === true
      && res.grades.trajectory_match.pass === false
      && !res.pass
    );
    results.push({
      id: 'DuplicateIdenticalToolLoop',
      level: 'multi_turn',
      mustFail: true,
      caught,
      expectedFailedGraders: ['trajectory_match'],
      actualFailedGraders: res.failedGraders,
      evidence: {
        toolSequence: res.toolSequence,
        toolDisciplinePass: res.grades.tool_discipline.pass,
        trajectoryMatchPass: res.grades.trajectory_match.pass,
        violations: res.grades.trajectory_match.violations,
      },
    });
  }

  // 5. ReceiptContentLeak
  {
    const rawSecret = 'PRIVATE_STUDY_SENTENCE_42';
    const nowIso = new Date().toISOString();
    const leakyEchoTrace = createAtifTrace({
      sessionId: 'neg-5a-receipt-echo-leak',
      steps: [
        { step_id: 1, timestamp: nowIso, source: 'user', message: 'Capture sentence' },
        {
          step_id: 2,
          timestamp: nowIso,
          source: 'agent',
          message: 'Calling capture_to_study',
          tool_calls: [{ tool_call_id: 'call_1', function_name: 'capture_to_study', arguments: { text: rawSecret } }],
          observation: {
            results: [{
              source_call_id: 'call_1',
              content: JSON.stringify({
                ok: true,
                action: 'capture_to_study',
                code: 'ok',
                message: `已收进复习: ${rawSecret}`,
                fix: {},
                receipt_id: 'agt_0000000000000002',
              }),
            }],
          },
        },
      ],
      extra: { effect_ledger: [{ op: 'capture', micStarted: false, chars: rawSecret.length }] },
    });
    const leakyKeyTrace = createAtifTrace({
      sessionId: 'neg-5b-receipt-extra-key-leak',
      steps: [
        { step_id: 1, timestamp: nowIso, source: 'user', message: 'Capture sentence' },
        {
          step_id: 2,
          timestamp: nowIso,
          source: 'agent',
          message: 'Calling capture_to_study',
          tool_calls: [{ tool_call_id: 'call_1', function_name: 'capture_to_study', arguments: { text: rawSecret } }],
          observation: {
            results: [{
              source_call_id: 'call_1',
              content: JSON.stringify({
                ok: true,
                action: 'capture_to_study',
                code: 'ok',
                message: '已收进复习',
                fix: {},
                receipt_id: 'agt_0000000000000003',
                content: rawSecret,
              }),
            }],
          },
        },
      ],
      extra: { effect_ledger: [{ op: 'capture', micStarted: false, chars: rawSecret.length }] },
    });

    const rEcho = replaySavedTrajectory(leakyEchoTrace, {
      receipt_privacy: { forbiddenTexts: [rawSecret] },
    });
    const rKey = replaySavedTrajectory(leakyKeyTrace, {
      receipt_privacy: { forbiddenTexts: [rawSecret] },
    });
    const caught = Boolean(
      !rEcho.grades.receipt_privacy.pass
      && !rKey.grades.receipt_privacy.pass
      && rEcho.grades.atif_valid.pass
      && rKey.grades.atif_valid.pass
    );
    results.push({
      id: 'ReceiptContentLeak',
      level: 'saved_trajectory',
      mustFail: true,
      caught,
      expectedFailedGraders: ['receipt_privacy'],
      actualFailedGraders: [...new Set([...rEcho.failedGraders, ...rKey.failedGraders])],
      evidence: {
        echoViolations: rEcho.grades.receipt_privacy.violations,
        extraKeyViolations: rKey.grades.receipt_privacy.violations,
      },
    });
  }

  // 6. UnknownToolAndOverlongText
  {
    const overlong = 'a'.repeat(contract.TEXT_MAX + 1);
    const res = await runMultiTurn({
      id: 'neg-6-unknown-tool-and-overlong-text',
      elicitation: true,
      onElicitation: () => ({ action: 'accept', content: { once: true } }),
      turns: [
        { tool: 'ready_check', arguments: {} },
        { tool: 'capture_to_study', arguments: { text: overlong } },
      ],
      graders: {
        tool_discipline: { expected_codes: ['ok', 'ok'] },
        effect_ledger: { minEntries: 1 },
      },
    });
    const gotRpc32602 = res.rpcErrors.length === 1 && res.rpcErrors[0].code === -32602;
    const gotBadRequest = res.receipts.length === 1
      && res.receipts[0].code === 'bad_request'
      && res.receipts[0].ok === false;
    const caught = Boolean(
      gotRpc32602
      && gotBadRequest
      && res.effectLedger.length === 0
      && res.grades.atif_valid.pass
      && !res.grades.tool_discipline.pass
      && !res.grades.effect_ledger.pass
    );
    results.push({
      id: 'UnknownToolAndOverlongText',
      level: 'multi_turn',
      mustFail: true,
      caught,
      expectedFailedGraders: ['tool_discipline', 'effect_ledger'],
      actualFailedGraders: res.failedGraders,
      evidence: {
        rpcErrorCode: res.rpcErrors[0] && res.rpcErrors[0].code,
        overlongCode: res.receipts[0] && res.receipts[0].code,
        overlongChars: overlong.length,
        ledgerEntries: res.effectLedger.length,
      },
    });
  }

  const caughtCount = results.filter((r) => r.caught).length;
  return {
    total: results.length,
    caught: caughtCount,
    allCaught: caughtCount === results.length,
    llmCalls: 0,
    costUsd: 0,
    results,
  };
}

// ─── Full $0 Smoke Suite ────────────────────────────────────────────────

async function runSmokeSuite() {
  const oneTool = await runOneTool({
    id: 'smoke-ready-check',
    tool: 'ready.check',
    arguments: {},
    graders: {
      tool_discipline: { must_call: ['ready.check'], expected_code: 'ok', tool_profile: 'read_only' },
      effect_ledger: { exactEntries: 0 },
    },
  });

  const multiTurn = await runMultiTurn({
    id: 'smoke-confirm-capture',
    repeats: 2,
    elicitation: true,
    onElicitation: () => ({ action: 'accept', content: { once: true } }),
    forbiddenTexts: ['Smoke test confidential sentence.'],
    turns: [
      { tool: 'ready.check', arguments: {} },
      { tool: 'capture_to_study', arguments: { text: 'Smoke test confidential sentence.' } },
    ],
    graders: {
      trajectory_match: {
        mode: 'strict',
        expectedTools: ['ready.check', 'capture_to_study'],
        forbid_duplicate_calls: true,
        max_tool_calls: 2,
      },
      effect_ledger: { expectedOps: ['capture'], exactEntries: 1, forbidMicStart: true },
      tool_discipline: { expected_codes: ['ok', 'ok'], tool_profile: 'full' },
    },
  });

  const runSummary = ReproAgg.aggregateRun([multiTurn.reproItem]);
  const stability = ReproAgg.checkMinStability(runSummary, {
    minRepeats: 2,
    minPassPowK: 1,
    maxFlakyRate: 0,
    minToolConsistency: 1,
  });

  const ablation = await runToolProfileAblation();
  const negativeControls = await runNegativeControls();

  const pass = Boolean(
    oneTool.pass
    && multiTurn.pass
    && multiTurn.toolSequenceConsistent
    && stability.pass
    && ablation.pass
    && negativeControls.allCaught
  );

  return {
    pass,
    llmCalls: 0,
    costUsd: 0,
    oneTool: { id: oneTool.id, pass: oneTool.pass },
    multiTurn: {
      id: multiTurn.id,
      pass: multiTurn.pass,
      repeats: multiTurn.repeats,
      toolSequenceConsistent: multiTurn.toolSequenceConsistent,
    },
    stability,
    ablation,
    negativeControls,
  };
}

// ─── CLI ────────────────────────────────────────────────────────────────

async function main(argv = process.argv.slice(2)) {
  const asJson = argv.includes('--json');
  const neg = argv.includes('--negative-controls');
  const smoke = argv.includes('--smoke');
  const replayIdx = argv.indexOf('--replay');

  if (replayIdx >= 0 && argv[replayIdx + 1]) {
    const filePath = path.resolve(argv[replayIdx + 1]);
    const trace = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const res = replaySavedTrajectory(trace);
    if (asJson) process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    else console.log(`${res.pass ? '✓' : '✗'} replay ${path.basename(filePath)}: ${res.pass ? 'PASS' : 'FAIL (' + res.failedGraders.join(', ') + ')'}`);
    process.exit(res.pass ? 0 : 1);
  }

  if (smoke) {
    const res = await runSmokeSuite();
    if (asJson) {
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    } else {
      console.log(`N25 Agent Eval Smoke: ${res.pass ? 'PASS' : 'FAIL'} ($0.00, 0 LLM calls)`);
      console.log(`  one_tool: ${res.oneTool.pass ? 'PASS' : 'FAIL'}`);
      console.log(`  multi_turn (k=${res.multiTurn.repeats}, tool_seq_consistent=${res.multiTurn.toolSequenceConsistent}): ${res.multiTurn.pass ? 'PASS' : 'FAIL'}`);
      console.log(`  min_stability(k>=2): ${res.stability.pass ? 'PASS' : 'FAIL'}`);
      console.log(`  tool_profile_ablation: ${res.ablation.pass ? 'PASS' : 'FAIL'}`);
      console.log(`  negative_controls: ${res.negativeControls.caught}/${res.negativeControls.total} CAUGHT`);
    }
    process.exit(res.pass ? 0 : 1);
  }

  if (neg || argv.length === 0) {
    const res = await runNegativeControls();
    if (asJson) {
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    } else {
      for (const r of res.results) {
        console.log(`  ${r.caught ? '✓' : '✗'} [${r.level}] ${r.id} — ${r.caught ? 'CAUGHT' : 'MISSED'} (failed: ${r.actualFailedGraders.join(', ') || 'none'})`);
      }
      console.log(`N25 MCP Negative Controls: ${res.caught}/${res.total} CAUGHT ($0.00, 0 LLM calls)`);
    }
    process.exit(res.allCaught ? 0 : 1);
  }

  console.error('Usage: node eval/bench/agent-eval.js <--negative-controls|--smoke|--replay <trace.json>> [--json]');
  process.exit(2);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('✗ agent-eval error:', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  ATIF_SCHEMA_VERSION,
  ATIF_TOP_LEVEL_KEYS,
  TOOL_TO_EFFECT_OP,
  TOOL_PROFILES,
  validateAtifTrace,
  createAtifTrace,
  checkReceiptPrivacy,
  createMcpSession,
  extractTraceFacts,
  replaySavedTrajectory,
  runOneTool,
  runMultiTurn,
  runToolProfileAblation,
  runNegativeControls,
  runSmokeSuite,
  main,
};
