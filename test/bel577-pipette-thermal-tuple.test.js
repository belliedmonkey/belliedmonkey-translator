'use strict';
// test/bel577-pipette-thermal-tuple.test.js — BEL-577 Pipette 热稳态门禁与部署元组单测
//
// 覆盖：
//   1. Oracle 通过：nominal 干净部署元组校验通过
//   2. Mutant 拦截：.serious / .critical 热态触发 thermalThrottled=true 且门禁拒收
//   3. 冷却等待回升：serious -> fair -> nominal 精确计入冷却耗时
//   4. 缺失字段拦截：quant/runtime/contextLen 缺失或非法必拦
//   5. 跨元组错配检测与算存比推测解码（DSpark vs DFlash2 vs 8GB 护栏）
//   6. 本机热态与硬件探针 smoke（不抛异常）

const { describe, test, ok, eq, deepEq } = require('./harness');
const Pipette = require('../eval/bench/lib/pipette-thermal-tuple.js');
const { validateRunSpec } = require('../eval/bench/preflight.js');

describe('BEL-577 · Pipette 热稳态门禁、部署元组与算存比策略', () => {
  const cleanTuple = {
    model: 'LFM3-1.7B',
    quant: 'QAD-Q4_0',
    runtime: 'llama.cpp-1.2.0-metal',
    hardware: 'Apple M2 Pro (16 GB)',
    osVersion: 'darwin 26.0.0',
    thermalStateBefore: 'nominal',
    thermalStateAfter: 'nominal',
    contextLen: 4096,
  };

  test('Oracle：干净 nominal 完整部署元组严格校验通过', () => {
    const res = Pipette.validateDeploymentTuple(cleanTuple, { requireStrictNominal: true });
    eq(res.valid, true, res.errors.join('; '));
    eq(res.thermal.thermalThrottled, false);
    eq(res.thermal.gatePassed, true);
  });

  test('Mutant 1：注入 .serious / .critical 热态必须标为 thermalThrottled=true 并拦截', () => {
    const serious = Pipette.evaluateThermalReadiness({
      thermalStateBefore: 'nominal',
      thermalStateAfter: 'serious',
      cooldownWaitedMs: 0,
    });
    eq(serious.gatePassed, false);
    eq(serious.thermalThrottled, true);
    ok(/thermal_throttled\(nominal->serious\)/.test(serious.pollutionReason));

    const critical = Pipette.evaluateThermalReadiness({
      thermalStateBefore: 'critical',
      thermalStateAfter: 'fair',
      cooldownWaitedMs: 30000,
    });
    eq(critical.gatePassed, false);
    eq(critical.thermalThrottled, true);

    const pollutedTuple = Pipette.validateDeploymentTuple({
      ...cleanTuple,
      thermalStateAfter: 'serious',
    });
    eq(pollutedTuple.valid, false);
    eq(pollutedTuple.thermal.thermalThrottled, true);
  });

  test('Mutant 2：缺失/空白部署元组字段或负数 contextLen 必被拦截', () => {
    const badQuant = Pipette.validateDeploymentTuple({ ...cleanTuple, quant: '  ' });
    eq(badQuant.valid, false);
    ok(badQuant.errors.some((e) => e.includes('deploymentTuple.quant')));

    const badRuntime = Pipette.validateDeploymentTuple({ ...cleanTuple, runtime: '' });
    eq(badRuntime.valid, false);
    ok(badRuntime.errors.some((e) => e.includes('deploymentTuple.runtime')));

    const badCtx = Pipette.validateDeploymentTuple({ ...cleanTuple, contextLen: -1 });
    eq(badCtx.valid, false);
    ok(badCtx.errors.some((e) => e.includes('contextLen')));
  });

  test('冷却轮询在 serious -> fair -> nominal 恢复时立即放行并准确累计等待毫秒', () => {
    const states = ['serious', 'fair', 'nominal'];
    let idx = 0;
    const sleeps = [];
    const res = Pipette.waitForThermalReadiness({
      maxCooldownSec: 5,
      pollIntervalSec: 1,
      probe: () => states[Math.min(idx++, states.length - 1)],
      sleepSync: (ms) => sleeps.push(ms),
    });
    eq(res.state, 'nominal');
    eq(res.cooldownWaitedMs, 2000);
    deepEq(sleeps, [1000, 1000]);
  });

  test('pmset -g therm 解析与 strict-nominal 模式对 fair 拦截', () => {
    eq(Pipette.parsePmsetThermOutput('Note: No thermal warning level has been recorded').state, 'nominal');
    eq(Pipette.parsePmsetThermOutput('CPU_Speed_Limit = 100').state, 'nominal');
    eq(Pipette.parsePmsetThermOutput('CPU_Speed_Limit = 85').state, 'fair');
    eq(Pipette.parsePmsetThermOutput('CPU_Speed_Limit = 60').state, 'serious');
    eq(Pipette.parsePmsetThermOutput('CPU_Speed_Limit = 40').state, 'critical');
    eq(Pipette.normalizeThermalState('2'), 'serious');

    const fairStrict = Pipette.evaluateThermalReadiness(
      { thermalStateBefore: 'nominal', thermalStateAfter: 'fair' },
      { requireStrictNominal: true }
    );
    eq(fairStrict.gatePassed, false);
    eq(fairStrict.thermalThrottled, false);
  });

  test('跨部署元组比对捕获 quant/runtime/hardware 错配', () => {
    eq(Pipette.compareDeploymentTuples(cleanTuple, { ...cleanTuple }).comparable, true);
    const mismatch = Pipette.compareDeploymentTuples(cleanTuple, { ...cleanTuple, quant: 'Q8_0' });
    eq(mismatch.comparable, false);
    ok(mismatch.mismatches.some((m) => m.includes('quant:')));
  });

  test('算存比分层推测解码策略（BEL-534 联动）：8GB 关闭 / M2-M4 用 DSpark / M5 Max 用 DFlash2', () => {
    eq(Pipette.recommendSpeculativeDrafter({ chipBrand: 'Apple M1', unifiedMemoryGB: 8 }).tier, 'none_memory_guard');
    eq(Pipette.recommendSpeculativeDrafter({ chipBrand: 'Apple M2 Pro', unifiedMemoryGB: 16 }).tier, 'dspark_light_block9');
    eq(Pipette.recommendSpeculativeDrafter({ chipBrand: 'Apple M4', unifiedMemoryGB: 16 }).tier, 'dspark_light_block9');
    eq(Pipette.recommendSpeculativeDrafter({ chipBrand: 'Apple M5 Max', unifiedMemoryGB: 64 }).tier, 'dflash2_tree_block15');
  });

  test('preflight.js 集成：合法 deploymentTuple 通过，受污染热态被 preflight 硬拦', () => {
    const baseSpec = {
      suite: 'BM-Model',
      target: 'M2',
      promptVersion: 'v1.0',
      repeats: 3,
      stabilityGate: true,
      deploymentTuple: cleanTuple,
    };
    const passRes = validateRunSpec(baseSpec);
    eq(passRes.ok, true, passRes.errors.join('; '));

    const failRes = validateRunSpec({
      ...baseSpec,
      deploymentTuple: { ...cleanTuple, thermalStateAfter: 'serious' },
    });
    eq(failRes.ok, false);
    ok(failRes.errors.some((e) => e.includes('thermal_throttled')));
  });

  test('本机硬件与热态探针真实执行且不抛异常', () => {
    const hw = Pipette.detectHostHardwareSummary();
    ok(hw.hardware.length > 0 && hw.unifiedMemoryGB >= 4);
    const therm = Pipette.probeHostThermalState({ skipSwiftProbe: true });
    ok(Pipette.VALID_THERMAL_STATES.includes(therm.state));
  });
});
