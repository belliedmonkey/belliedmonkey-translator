'use strict';
// eval/bench/lib/pipette-thermal-tuple.js — BEL-577
//
// Clean-room Apache-2.0-aligned implementation of Pipette-style on-device benchmark
// hygiene for BM-Bench:
//   1. Pre-run & post-run Thermal Readiness Gate (`nominal`/`fair`/`serious`/`critical`)
//      with cooldown wait and explicit throttling pollution flagging.
//   2. Indivisible Full Deployment Tuple validation:
//      (model, quant, runtime, hardware, osVersion, thermalStateBefore, thermalStateAfter, contextLen).
//   3. Hardware compute-to-memory speculative drafter policy (DSpark vs DFlash2 vs disabled)
//      to guide Apple Silicon local inference profiling (linked to BEL-534).

const os = require('os');
const { execFileSync } = require('child_process');
const { checkTextHygiene } = require('../validate.js');

const VALID_THERMAL_STATES = Object.freeze([
  'nominal',
  'fair',
  'serious',
  'critical',
  'unknown',
]);

const THROTTLED_THERMAL_STATES = new Set(['serious', 'critical']);

const REQUIRED_TUPLE_STRING_FIELDS = Object.freeze([
  'model',
  'quant',
  'runtime',
  'hardware',
  'osVersion',
]);

function normalizeThermalState(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === '0' || s === 'nominal' || s === 'normal') return 'nominal';
  if (s === '1' || s === 'fair' || s === 'moderate') return 'fair';
  if (s === '2' || s === 'serious' || s === 'heavy') return 'serious';
  if (s === '3' || s === 'critical' || s === 'trapping' || s === 'sleeping') return 'critical';
  return 'unknown';
}

function parsePmsetThermOutput(stdout) {
  const text = String(stdout || '');
  const m = /CPU_Speed_Limit\s*=\s*(\d+)/i.exec(text);
  if (m) {
    const pct = Number(m[1]);
    if (pct >= 95) return { state: 'nominal', cpuSpeedLimitPct: pct, source: 'pmset-therm' };
    if (pct >= 80) return { state: 'fair', cpuSpeedLimitPct: pct, source: 'pmset-therm' };
    if (pct >= 50) return { state: 'serious', cpuSpeedLimitPct: pct, source: 'pmset-therm' };
    return { state: 'critical', cpuSpeedLimitPct: pct, source: 'pmset-therm' };
  }
  if (/no thermal warning level has been recorded/i.test(text)) {
    return { state: 'nominal', cpuSpeedLimitPct: 100, source: 'pmset-therm' };
  }
  return { state: 'unknown', cpuSpeedLimitPct: null, source: 'pmset-therm-unparsed' };
}

/**
 * Probes current macOS host thermal state using Foundation ProcessInfo.thermalState
 * via Swift one-liner (preferred) with `pmset -g therm` fallback.
 */
function probeHostThermalState(opts = {}) {
  if (process.platform !== 'darwin') {
    return {
      state: 'unknown',
      source: `unsupported-platform:${process.platform}`,
      fallbackNote: 'Non-darwin host; use explicit cooldown interval and latency drift slope guard.',
    };
  }
  if (!opts.skipSwiftProbe) {
    try {
      const swiftCode =
        'import Foundation; let s = ProcessInfo.processInfo.thermalState; ' +
        'let n = [0:"nominal",1:"fair",2:"serious",3:"critical"][s.rawValue] ?? "unknown"; print(n)';
      const out = execFileSync('swift', ['-e', swiftCode], {
        encoding: 'utf8',
        timeout: opts.timeoutMs || 8000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const state = normalizeThermalState(out);
      if (state !== 'unknown') {
        return { state, source: 'darwin-processinfo-thermalstate' };
      }
    } catch (_) {
      // Fall through to pmset -g therm
    }
  }
  try {
    const out = execFileSync('pmset', ['-g', 'therm'], {
      encoding: 'utf8',
      timeout: opts.timeoutMs || 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parsePmsetThermOutput(out);
  } catch (err) {
    return {
      state: 'unknown',
      source: 'probe-unavailable',
      fallbackNote: `Thermal probe unavailable (${err.message}); apply fixed inter-run cooldown and flag drift.`,
    };
  }
}

function detectHostHardwareSummary() {
  const cpus = os.cpus();
  const cpuModel = (cpus && cpus[0] && cpus[0].model ? cpus[0].model : process.arch).trim();
  const memGB = Math.round(os.totalmem() / (1024 ** 3));
  return {
    hardware: `${cpuModel} (${memGB} GB)`,
    chipBrand: cpuModel,
    unifiedMemoryGB: memGB,
    osVersion: `${process.platform} ${os.release()}`,
  };
}

function waitForThermalReadiness(opts = {}) {
  const maxCooldownSec = Number.isFinite(opts.maxCooldownSec) ? Math.max(0, opts.maxCooldownSec) : 30;
  const pollIntervalSec = Number.isFinite(opts.pollIntervalSec) ? Math.max(0.05, opts.pollIntervalSec) : 1;
  const probeFn = opts.probe || (() => probeHostThermalState().state);
  const sleepFn =
    opts.sleepSync ||
    ((ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        // bounded short sync wait for CLI benchmark harness
      }
    });

  let state = normalizeThermalState(probeFn());
  if (state === 'nominal' || maxCooldownSec <= 0) {
    return { state, cooldownWaitedMs: 0 };
  }
  let waitedSec = 0;
  while (state !== 'nominal' && waitedSec + 1e-6 < maxCooldownSec) {
    const step = Math.min(pollIntervalSec, maxCooldownSec - waitedSec);
    sleepFn(Math.round(step * 1000));
    waitedSec += step;
    state = normalizeThermalState(probeFn());
  }
  return {
    state,
    cooldownWaitedMs: Math.round(waitedSec * 1000 * 10) / 10,
  };
}

function evaluateThermalReadiness(input = {}, opts = {}) {
  const before = normalizeThermalState(input.thermalStateBefore ?? input.stateBefore);
  const after = normalizeThermalState(input.thermalStateAfter ?? input.stateAfter);
  const cooldownWaitedMs = Number.isFinite(input.cooldownWaitedMs) ? Math.max(0, input.cooldownWaitedMs) : 0;
  const requireStrictNominal = Boolean(opts.requireStrictNominal);
  const allowUnknownWithCooldownFallback = Boolean(opts.allowUnknownWithCooldownFallback);

  const thermalThrottled = THROTTLED_THERMAL_STATES.has(before) || THROTTLED_THERMAL_STATES.has(after);
  const hasUnknown = before === 'unknown' || after === 'unknown';
  const nonNominal = before !== 'nominal' || after !== 'nominal';

  const reasons = [];
  if (thermalThrottled) {
    reasons.push(`thermal_throttled(${before}->${after})`);
  }
  if (hasUnknown && !allowUnknownWithCooldownFallback) {
    reasons.push(`thermal_state_unknown(${before}->${after})`);
  }
  if (requireStrictNominal && nonNominal && !thermalThrottled && !hasUnknown) {
    reasons.push(`thermal_not_nominal(${before}->${after})`);
  }

  return {
    thermalStateBefore: before,
    thermalStateAfter: after,
    cooldownWaitedMs,
    thermalThrottled,
    gatePassed: reasons.length === 0,
    pollutionReason: reasons.length ? reasons.join(';') : null,
  };
}

function validateDeploymentTuple(tuple, opts = {}) {
  const errors = [];
  if (!tuple || typeof tuple !== 'object' || Array.isArray(tuple)) {
    return { valid: false, errors: ['deploymentTuple must be an object'], thermal: null };
  }

  for (const field of REQUIRED_TUPLE_STRING_FIELDS) {
    if (typeof tuple[field] !== 'string' || tuple[field].trim().length === 0) {
      errors.push(`deploymentTuple.${field} must be a non-empty string`);
    }
  }

  if (typeof tuple.contextLen !== 'number' || !Number.isInteger(tuple.contextLen) || tuple.contextLen < 0) {
    errors.push('deploymentTuple.contextLen must be a non-negative integer');
  }

  const rawBefore = String(tuple.thermalStateBefore || '').trim().toLowerCase();
  const rawAfter = String(tuple.thermalStateAfter || '').trim().toLowerCase();
  if (!VALID_THERMAL_STATES.includes(rawBefore)) {
    errors.push(`deploymentTuple.thermalStateBefore invalid: "${tuple.thermalStateBefore}"`);
  }
  if (!VALID_THERMAL_STATES.includes(rawAfter)) {
    errors.push(`deploymentTuple.thermalStateAfter invalid: "${tuple.thermalStateAfter}"`);
  }

  const thermal = evaluateThermalReadiness(
    {
      thermalStateBefore: rawBefore,
      thermalStateAfter: rawAfter,
      cooldownWaitedMs: tuple.cooldownWaitedMs || 0,
    },
    opts
  );
  if (!thermal.gatePassed) {
    errors.push(`deploymentTuple thermal gate failed: ${thermal.pollutionReason}`);
  }

  errors.push(...checkTextHygiene(JSON.stringify(tuple), 'deploymentTuple'));

  return {
    valid: errors.length === 0,
    errors,
    thermal,
  };
}

function compareDeploymentTuples(baselineTuple, candidateTuple, opts = {}) {
  const mismatches = [];
  if (!baselineTuple || !candidateTuple) {
    return { comparable: false, mismatches: ['missing_tuple'] };
  }
  const fields = opts.strictAllFields
    ? ['hardware', 'osVersion', 'runtime', 'quant', 'contextLen']
    : ['hardware', 'runtime', 'quant'];
  for (const f of fields) {
    if (baselineTuple[f] !== candidateTuple[f]) {
      mismatches.push(`${f}: baseline="${baselineTuple[f]}" vs candidate="${candidateTuple[f]}"`);
    }
  }
  return {
    comparable: mismatches.length === 0,
    mismatches,
  };
}

/**
 * Hardware compute-to-memory speculative drafter sizing policy (BEL-577 / BEL-534):
 * - <= 8 GB RAM: disable drafter to stay inside mobile/legacy memory envelope.
 * - High compute-to-memory Max/Ultra (>= M5 Max / Ultra with >= 24 GB): DFlash2 block-15 tree.
 * - Mainstream M1-M4 / M2 Pro (16-24 GB): lighter DSpark block-9 drafter.
 */
function recommendSpeculativeDrafter({ chipBrand = '', unifiedMemoryGB = 16 } = {}) {
  if (unifiedMemoryGB <= 8) {
    return {
      tier: 'none_memory_guard',
      draftBlockSize: 0,
      rationale: '<=8GB RAM host disables speculative drafter to protect memory headroom.',
    };
  }
  const lower = String(chipBrand).toLowerCase();
  const isHighCompute =
    (lower.includes('m5 max') || lower.includes('m5 ultra') || lower.includes('m4 ultra') || lower.includes('m3 ultra')) &&
    unifiedMemoryGB >= 24;
  if (isHighCompute) {
    return {
      tier: 'dflash2_tree_block15',
      draftBlockSize: 15,
      rationale: 'High compute-to-memory Max/Ultra silicon sustains DFlash2 block-15 tree verification.',
    };
  }
  return {
    tier: 'dspark_light_block9',
    draftBlockSize: 9,
    rationale: 'Mainstream Apple Silicon (M1-M4 / M2 Pro 16-24GB) favors lighter DSpark block-9 drafter.',
  };
}

module.exports = {
  VALID_THERMAL_STATES,
  THROTTLED_THERMAL_STATES,
  REQUIRED_TUPLE_STRING_FIELDS,
  normalizeThermalState,
  parsePmsetThermOutput,
  probeHostThermalState,
  detectHostHardwareSummary,
  waitForThermalReadiness,
  evaluateThermalReadiness,
  validateDeploymentTuple,
  compareDeploymentTuples,
  recommendSpeculativeDrafter,
};
