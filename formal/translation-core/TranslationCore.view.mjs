export const title = "BelliedMonkey TranslationCore Engine";

export const state = (v) => {
  const inflight = v.reqs.length;
  const cd = v.cooldowns.length;
  if (v.halted) return `Halted (${v.haltCode || "unknown"}, epoch ${v.epoch})`;
  if (inflight > 0) return `Fetching (${inflight} in flight, epoch ${v.epoch})`;
  if (cd > 0) return `Cooldown (${cd} pending, epoch ${v.epoch})`;
  return `Idle (epoch ${v.epoch})`;
};

export const step = (action, from, to) => {
  if (action === "PumpSkipPre") return "pre-skip same-language unit";
  if (action === "PumpStart") return "pump starts translate()";
  if (action === "PumpWhileHalted") return "halted pump marks active units error";
  if (action === "SettleOk") return "translate() resolves with text";
  if (action === "SettleEmpty") return "translate() resolves empty";
  if (action === "SettleHaltImmediate") return "translate() rejects (credit_exhausted/auth)";
  if (action === "SettleStalled") return "120s stall watchdog fires";
  if (action === "SettleTimeout") return "translate() rejects (timeout)";
  if (action === "SettleHttpTransient") return "translate() rejects (transient http)";
  if (action === "CooldownFire") return "RETRY_GAP_MS clears _fetching";
  if (action === "UserRetry") return "user clicks retry()";
  if (action === "UserReset") return "settings/toggle calls reset()";
  if (action === "Done") return "all settled";
  return action;
};
