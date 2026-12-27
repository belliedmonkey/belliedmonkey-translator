#!/usr/bin/env node
'use strict';
// eval/bench/preflight.js — Pre-Run Benchmark Schema Validation Gate (BEL-556)
//
// Validates benchmark run specs BEFORE any paid API call executes:
//   - strict allowlist for `suite` and `target`
//   - `repeats >= 2` required when `stabilityGate: true`
//   - `promptVersion` format `/^v\d+(?:\.\d+)?$/`
//   - fixture file existence, valid JSON, hygiene, and authorship/provenance checks
//   - strict rejection of unknown top-level spec keys and unknown `overrides` keys
//   - hard-block on free-credit (`grant`, `bt-relay`, `bmg_` tokens)
//
// Runs offline in <10ms at $0.00 API cost so typos fail before burning spend.
//
// Usage:
//   node eval/bench/preflight.js --spec <spec.json> [--json]
//   node eval/bench/preflight.js --suite BM-Model --target P_PAGE --prompt-version v1.0
//     --repeats 3 --stability-gate --fixture eval/bench/datasets/model-mt-public-v1.json [--json]

const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { checkTextHygiene } = require('./validate.js');
const { validateDeploymentTuple, evaluateThermalReadiness } = require('./lib/pipette-thermal-tuple.js');

const ROOT = path.resolve(__dirname, '..', '..');

const ALLOWED_SUITES = Object.freeze([
  'BM-Model',
  'BM-Realtime',
  'BM-Web',
  'BM-Docs',
  'BM-UX',
  'BM-Learn',
  'BM-Agent',
]);

const ALLOWED_TARGETS = Object.freeze([
  'P_PAGE',
  'P_CORRECT',
  'P_SEG_PROMPT',
  'BM_LEARN',
  'L1.2',
  'M1',
  'M2',
  'M2b',
  'M3',
  'M4',
  'M5',
  'W1',
  'W2',
  'R1',
  'R2',
  'D1',
  'D2',
  'Q1',
  'N25_AGENT',
]);

const ALLOWED_FLAVORS = Object.freeze(['global', 'china', 'both']);
const ALLOWED_MODES = Object.freeze(['dry-run', 'offline', 'smoke', 'live', 'replay']);
const ALLOWED_PRICING_WINDOWS = Object.freeze(['off_peak', 'peak', 'flat', 'local_free']);

const PROMPT_VERSION_RE = /^v\d+(?:\.\d+)?$/;

const ALLOWED_SPEC_KEYS = new Set([
  'suite',
  'target',
  'promptVersion',
  'repeats',
  'stabilityGate',
  'fixturePath',
  'fixturePaths',
  'datasetPath',
  'requireAuthorship',
  'models',
  'budgetCapUsd',
  'concurrency',
  'flavor',
  'mode',
  'pricingWindow',
  'overrides',
  'dryRun',
  'deploymentTuple',
  'thermalReadiness',
]);

const ALLOWED_OVERRIDE_KEYS = new Set([
  'temperature',
  'maxTokens',
  'concurrency',
  'retryBudget',
  'timeoutMs',
  'seed',
  'reasoningParams',
  'endpoint',
  'provider',
  'stream',
  'pricingWindow',
]);

const ALLOWED_SHORT_PROVENANCE = new Set([
  'self-measured',
  'third-party',
  'vendor-reported',
  'synthetic',
  'human-authored',
  'llm-generated-human-reviewed',
]);

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function checkFreeCreditGuard(value, label, errors) {
  const s = String(value || '').trim();
  if (!s) return;
  if (/^grant($|_)/i.test(s) || /^bmg_/i.test(s) || /bt-relay/i.test(s)) {
    errors.push(`FREE_CREDIT_FORBIDDEN: ${label} must not reference grant/bt-relay/bmg_ free-credit targets`);
  }
}

function validateFixtureFile(fixtureRef, { rootDir, requireAuthorship }, errors) {
  if (typeof fixtureRef !== 'string' || !fixtureRef.trim()) {
    errors.push('fixture path must be a non-empty string');
    return;
  }
  const abs = path.isAbsolute(fixtureRef) ? fixtureRef : path.resolve(rootDir, fixtureRef);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    errors.push(`fixture file not found: "${fixtureRef}"`);
    return;
  }

  if (path.extname(abs).toLowerCase() !== '.json') return;

  let raw;
  let parsed;
  try {
    raw = fs.readFileSync(abs, 'utf8');
    parsed = JSON.parse(raw);
  } catch (e) {
    errors.push(`fixture "${fixtureRef}" is invalid JSON: ${e.message}`);
    return;
  }

  for (const h of checkTextHygiene(raw, fixtureRef)) errors.push(h);

  if (!isPlainObject(parsed)) {
    if (requireAuthorship) errors.push(`fixture "${fixtureRef}" must be a JSON object carrying authorship/provenance`);
    return;
  }

  let hasAuthorship = false;

  if (parsed.authorship !== undefined) {
    if (typeof parsed.authorship === 'string') {
      if (parsed.authorship.trim().length > 0) hasAuthorship = true;
      else errors.push(`fixture "${fixtureRef}" has blank authorship`);
    } else if (isPlainObject(parsed.authorship)) {
      const okObj = (typeof parsed.authorship.author === 'string' && parsed.authorship.author.trim().length > 0)
        || (typeof parsed.authorship.provenance === 'string' && parsed.authorship.provenance.trim().length > 0)
        || (typeof parsed.authorship.source === 'string' && parsed.authorship.source.trim().length > 0);
      if (okObj) hasAuthorship = true;
      else errors.push(`fixture "${fixtureRef}" authorship object missing author/provenance/source`);
    } else {
      errors.push(`fixture "${fixtureRef}" authorship must be string or object`);
    }
  }

  if (parsed.provenance !== undefined) {
    if (typeof parsed.provenance !== 'string' || !parsed.provenance.trim()) {
      errors.push(`fixture "${fixtureRef}" provenance must be a non-empty string`);
    } else {
      const p = parsed.provenance.trim();
      if (!/\s/.test(p) && !ALLOWED_SHORT_PROVENANCE.has(p)) {
        errors.push(`fixture "${fixtureRef}" has unknown provenance "${p}"`);
      } else {
        hasAuthorship = true;
      }
    }
  }

  if (parsed.license !== undefined) {
    if (typeof parsed.license === 'string' && parsed.license.trim().length > 0) {
      hasAuthorship = true;
    } else if (isPlainObject(parsed.license) && Array.isArray(parsed.license.sources) && parsed.license.sources.length > 0) {
      hasAuthorship = true;
    }
  }

  if (requireAuthorship && !hasAuthorship) {
    errors.push(`fixture "${fixtureRef}" missing required authorship/provenance/license metadata`);
  }
}

function validateOverrides(overrides, errors) {
  if (!isPlainObject(overrides)) {
    errors.push('overrides must be a plain object');
    return;
  }
  for (const key of Object.keys(overrides)) {
    if (!ALLOWED_OVERRIDE_KEYS.has(key)) {
      errors.push(`unknown override key "${key}" (allowed: ${[...ALLOWED_OVERRIDE_KEYS].join(', ')})`);
    }
  }
  if (overrides.temperature !== undefined) {
    if (typeof overrides.temperature !== 'number' || !Number.isFinite(overrides.temperature) || overrides.temperature < 0 || overrides.temperature > 2) {
      errors.push(`overrides.temperature must be a number in [0, 2] (got ${JSON.stringify(overrides.temperature)})`);
    }
  }
  if (overrides.maxTokens !== undefined) {
    if (!Number.isInteger(overrides.maxTokens) || overrides.maxTokens < 1) {
      errors.push(`overrides.maxTokens must be a positive integer (got ${JSON.stringify(overrides.maxTokens)})`);
    }
  }
  if (overrides.concurrency !== undefined) {
    if (!Number.isInteger(overrides.concurrency) || overrides.concurrency < 1 || overrides.concurrency > 32) {
      errors.push(`overrides.concurrency must be an integer in [1, 32] (got ${JSON.stringify(overrides.concurrency)})`);
    }
  }
  if (overrides.retryBudget !== undefined) {
    if (!Number.isInteger(overrides.retryBudget) || overrides.retryBudget < 0 || overrides.retryBudget > 10) {
      errors.push(`overrides.retryBudget must be an integer in [0, 10] (got ${JSON.stringify(overrides.retryBudget)})`);
    }
  }
  if (overrides.timeoutMs !== undefined) {
    if (!Number.isInteger(overrides.timeoutMs) || overrides.timeoutMs < 100) {
      errors.push(`overrides.timeoutMs must be an integer >= 100 (got ${JSON.stringify(overrides.timeoutMs)})`);
    }
  }
  if (overrides.seed !== undefined && !Number.isInteger(overrides.seed)) {
    errors.push(`overrides.seed must be an integer (got ${JSON.stringify(overrides.seed)})`);
  }
  if (overrides.stream !== undefined && typeof overrides.stream !== 'boolean') {
    errors.push(`overrides.stream must be boolean (got ${JSON.stringify(overrides.stream)})`);
  }
  if (overrides.reasoningParams !== undefined && !isPlainObject(overrides.reasoningParams)) {
    errors.push('overrides.reasoningParams must be a plain object');
  }
  if (overrides.pricingWindow !== undefined && !ALLOWED_PRICING_WINDOWS.includes(overrides.pricingWindow)) {
    errors.push(`overrides.pricingWindow "${overrides.pricingWindow}" not in [${ALLOWED_PRICING_WINDOWS.join(', ')}]`);
  }
  if (overrides.provider !== undefined) {
    if (typeof overrides.provider !== 'string' || !overrides.provider.trim()) {
      errors.push('overrides.provider must be a non-empty string');
    } else {
      checkFreeCreditGuard(overrides.provider, 'overrides.provider', errors);
    }
  }
  if (overrides.endpoint !== undefined) {
    if (typeof overrides.endpoint !== 'string' || !/^https?:\/\//.test(overrides.endpoint.trim())) {
      errors.push(`overrides.endpoint must be an http(s) URL (got ${JSON.stringify(overrides.endpoint)})`);
    } else {
      checkFreeCreditGuard(overrides.endpoint, 'overrides.endpoint', errors);
    }
  }
}

function validateRunSpec(spec, opts = {}) {
  const t0 = performance.now();
  const rootDir = opts.rootDir || ROOT;
  const errors = [];
  const warnings = [];

  if (!isPlainObject(spec)) {
    return {
      ok: false,
      errors: ['run spec must be a plain JSON object'],
      warnings,
      elapsedMs: Math.round((performance.now() - t0) * 1000) / 1000,
      costUsd: 0,
    };
  }

  for (const key of Object.keys(spec)) {
    if (!ALLOWED_SPEC_KEYS.has(key)) {
      errors.push(`unknown spec key "${key}" (strict preflight rejects typos before API spend)`);
    }
  }

  if (spec.suite === undefined && spec.target === undefined) {
    errors.push('at least one of suite or target is required');
  }
  if (spec.suite !== undefined && !ALLOWED_SUITES.includes(spec.suite)) {
    errors.push(`unknown suite "${spec.suite}" (allowed: ${ALLOWED_SUITES.join(', ')})`);
  }
  if (spec.target !== undefined && !ALLOWED_TARGETS.includes(spec.target)) {
    errors.push(`unknown target "${spec.target}" (allowed: ${ALLOWED_TARGETS.join(', ')})`);
  }

  if (spec.promptVersion !== undefined) {
    if (typeof spec.promptVersion !== 'string' || !PROMPT_VERSION_RE.test(spec.promptVersion)) {
      errors.push(`invalid promptVersion "${spec.promptVersion}": must match ${PROMPT_VERSION_RE}`);
    }
  } else if (opts.requirePromptVersion) {
    errors.push('promptVersion is required');
  }

  if (spec.stabilityGate !== undefined && typeof spec.stabilityGate !== 'boolean') {
    errors.push(`stabilityGate must be boolean (got ${JSON.stringify(spec.stabilityGate)})`);
  }
  if (spec.repeats !== undefined) {
    if (!Number.isInteger(spec.repeats) || spec.repeats < 1 || spec.repeats > 50) {
      errors.push(`repeats must be an integer in [1, 50] (got ${JSON.stringify(spec.repeats)})`);
    }
  }
  if (spec.stabilityGate === true) {
    if (!Number.isInteger(spec.repeats) || spec.repeats < 2) {
      errors.push(`stabilityGate requires repeats >= 2 (got ${JSON.stringify(spec.repeats)})`);
    }
  }

  if (spec.flavor !== undefined && !ALLOWED_FLAVORS.includes(spec.flavor)) {
    errors.push(`invalid flavor "${spec.flavor}" (allowed: ${ALLOWED_FLAVORS.join(', ')})`);
  }
  if (spec.mode !== undefined && !ALLOWED_MODES.includes(spec.mode)) {
    errors.push(`invalid mode "${spec.mode}" (allowed: ${ALLOWED_MODES.join(', ')})`);
  }
  if (spec.pricingWindow !== undefined && !ALLOWED_PRICING_WINDOWS.includes(spec.pricingWindow)) {
    errors.push(`invalid pricingWindow "${spec.pricingWindow}" (allowed: ${ALLOWED_PRICING_WINDOWS.join(', ')})`);
  }
  if (spec.budgetCapUsd !== undefined) {
    if (typeof spec.budgetCapUsd !== 'number' || !Number.isFinite(spec.budgetCapUsd) || spec.budgetCapUsd < 0) {
      errors.push(`budgetCapUsd must be a non-negative number (got ${JSON.stringify(spec.budgetCapUsd)})`);
    }
  }
  if (spec.concurrency !== undefined) {
    if (!Number.isInteger(spec.concurrency) || spec.concurrency < 1 || spec.concurrency > 32) {
      errors.push(`concurrency must be an integer in [1, 32] (got ${JSON.stringify(spec.concurrency)})`);
    }
  }
  if (spec.dryRun !== undefined && typeof spec.dryRun !== 'boolean') {
    errors.push('dryRun must be boolean');
  }
  if (spec.requireAuthorship !== undefined && typeof spec.requireAuthorship !== 'boolean') {
    errors.push('requireAuthorship must be boolean');
  }
  if (spec.models !== undefined) {
    if (!Array.isArray(spec.models) || spec.models.length === 0) {
      errors.push('models must be a non-empty array of model identifiers');
    } else {
      for (const m of spec.models) {
        if (typeof m !== 'string' || !m.trim()) errors.push('models entries must be non-blank strings');
        else checkFreeCreditGuard(m, 'models[]', errors);
      }
    }
  }

  const fixtureList = [];
  if (spec.fixturePath !== undefined) fixtureList.push(spec.fixturePath);
  if (spec.datasetPath !== undefined) fixtureList.push(spec.datasetPath);
  if (spec.fixturePaths !== undefined) {
    if (!Array.isArray(spec.fixturePaths) || spec.fixturePaths.length === 0) {
      errors.push('fixturePaths must be a non-empty array of file paths');
    } else {
      fixtureList.push(...spec.fixturePaths);
    }
  }
  for (const ref of fixtureList) {
    validateFixtureFile(ref, { rootDir, requireAuthorship: spec.requireAuthorship === true }, errors);
  }

  if (spec.overrides !== undefined) {
    validateOverrides(spec.overrides, errors);
  }

  if (spec.deploymentTuple !== undefined) {
    const dtRes = validateDeploymentTuple(spec.deploymentTuple);
    if (!dtRes.valid) {
      for (const e of dtRes.errors) errors.push(e);
    }
  }

  if (spec.thermalReadiness !== undefined) {
    if (!isPlainObject(spec.thermalReadiness)) {
      errors.push('thermalReadiness must be a plain JSON object');
    } else {
      const trRes = evaluateThermalReadiness(spec.thermalReadiness);
      if (!trRes.gatePassed) {
        errors.push(`thermalReadiness gate failed: ${trRes.pollutionReason}`);
      }
    }
  }

  const elapsedMs = Math.round((performance.now() - t0) * 1000) / 1000;
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    elapsedMs,
    costUsd: 0,
    spec,
  };
}

function coerceCliValue(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+$/.test(raw)) return parseInt(raw, 10);
  if (/^-?\d+\.\d+$/.test(raw)) return parseFloat(raw);
  return raw;
}

function parseCliArgs(argv, rootDir = ROOT) {
  const opts = { json: false, specPath: null, inline: {}, cliErrors: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--spec') opts.specPath = argv[++i];
    else if (a.startsWith('--spec=')) opts.specPath = a.slice(7);
    else if (a === '--suite') opts.inline.suite = argv[++i];
    else if (a.startsWith('--suite=')) opts.inline.suite = a.slice(8);
    else if (a === '--target') opts.inline.target = argv[++i];
    else if (a.startsWith('--target=')) opts.inline.target = a.slice(9);
    else if (a === '--prompt-version') opts.inline.promptVersion = argv[++i];
    else if (a.startsWith('--prompt-version=')) opts.inline.promptVersion = a.slice(17);
    else if (a === '--repeats') opts.inline.repeats = Number(argv[++i]);
    else if (a.startsWith('--repeats=')) opts.inline.repeats = Number(a.slice(10));
    else if (a === '--stability-gate') opts.inline.stabilityGate = true;
    else if (a === '--require-authorship') opts.inline.requireAuthorship = true;
    else if (a === '--fixture') opts.inline.fixturePath = argv[++i];
    else if (a.startsWith('--fixture=')) opts.inline.fixturePath = a.slice(10);
    else if (a === '--flavor') opts.inline.flavor = argv[++i];
    else if (a.startsWith('--flavor=')) opts.inline.flavor = a.slice(9);
    else if (a === '--mode') opts.inline.mode = argv[++i];
    else if (a.startsWith('--mode=')) opts.inline.mode = a.slice(7);
    else if (a === '--budget-cap-usd') opts.inline.budgetCapUsd = Number(argv[++i]);
    else if (a.startsWith('--budget-cap-usd=')) opts.inline.budgetCapUsd = Number(a.slice(17));
    else if (a === '--override' || a.startsWith('--override=')) {
      const kv = a === '--override' ? argv[++i] : a.slice(11);
      const eqIdx = String(kv || '').indexOf('=');
      if (eqIdx > 0) {
        if (!opts.inline.overrides) opts.inline.overrides = {};
        const k = kv.slice(0, eqIdx);
        const v = kv.slice(eqIdx + 1);
        opts.inline.overrides[k] = coerceCliValue(v);
      } else {
        opts.cliErrors.push(`invalid --override "${kv || ''}" (expected key=value)`);
      }
    } else {
      opts.cliErrors.push(`unknown CLI argument "${a}" (strict preflight rejects CLI typos)`);
    }
  }
  let spec = opts.inline;
  if (opts.specPath) {
    const abs = path.isAbsolute(opts.specPath) ? opts.specPath : path.resolve(rootDir, opts.specPath);
    const loaded = JSON.parse(fs.readFileSync(abs, 'utf8'));
    spec = Object.assign({}, loaded, opts.inline);
  }
  return { json: opts.json, spec, cliErrors: opts.cliErrors };
}

function main(argv = process.argv.slice(2), rootDir = ROOT) {
  const { json, spec, cliErrors } = parseCliArgs(argv, rootDir);
  const res = validateRunSpec(spec, { rootDir });
  if (cliErrors && cliErrors.length) {
    res.errors = [...cliErrors, ...res.errors];
    res.ok = false;
  }
  if (json) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } else if (res.ok) {
    console.log(`✓ BM-Bench preflight passed (${res.elapsedMs}ms, $0.00 spend)`);
  } else {
    for (const e of res.errors) console.error('✗', e);
    console.error(`BM-Bench preflight failed (${res.errors.length} error(s), ${res.elapsedMs}ms, $0.00 spend)`);
  }
  if (!res.ok) process.exit(1);
  return res;
}

if (require.main === module) {
  main();
}

module.exports = {
  ALLOWED_SUITES,
  ALLOWED_TARGETS,
  ALLOWED_FLAVORS,
  ALLOWED_MODES,
  ALLOWED_PRICING_WINDOWS,
  PROMPT_VERSION_RE,
  ALLOWED_SPEC_KEYS,
  ALLOWED_OVERRIDE_KEYS,
  validateRunSpec,
  parseCliArgs,
  main,
};
