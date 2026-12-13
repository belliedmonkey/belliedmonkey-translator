export const title = "BelliedMonkey Multi-Device Learning Sync";

export const state = (v) => {
  const srv = v.serverLog.length;
  const anyStall = Object.values(v.stalledEnc).some(Boolean);
  const anyPush = Object.values(v.pushState).some((s) => s === "uploading");
  if (anyPush) return "Pushing";
  if (anyStall) return "Stalled on newer chunk";
  if (srv === 0) return "Idle (server empty)";
  return `Idle (${srv} server chunks)`;
};

export const step = (action, from, to) => {
  if (action === "TickClock") return "clock ticks";
  if (action === "NewerClientWrite") return "newer client writes encrypted chunk";
  if (action === "LocalCapture") return "user captures card";
  if (action === "LocalReview") return "user grades card";
  if (action === "UserDelete") return "user deletes card";
  if (action === "LocalEvict") return "device evicts card";
  if (action === "PushStart") return "device starts push";
  if (action === "PushCommitOk") return "push lands on server";
  if (action === "PushCommitFail") return "push fails (offline/quota)";
  if (action === "PullNext") return "device pulls next chunk";
  if (action === "Compact") return "device compacts and sweeps old rows";
  if (action === "Done") return "bound reached";
  return action;
};
