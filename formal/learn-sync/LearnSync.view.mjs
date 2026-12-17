export const title = "BelliedMonkey Multi-Device Learning Sync";

export const state = (v) => {
  const srv = v.serverLog.length;
  const anyStall = Object.values(v.stalledEnc).some(Boolean);
  const states = Object.values(v.pushState);
  if (states.some((s) => s === "uploading_progress")) return "Pushing progress (50 MB full)";
  if (states.some((s) => s === "uploading")) return v.quotaFull ? "Pushing bundle (50 MB full)" : "Pushing";
  if (anyStall) return "Stalled on newer chunk";
  const tag = v.quotaFull ? ", 50 MB full" : "";
  if (srv === 0) return `Idle (server empty${tag})`;
  return `Idle (${srv} server chunks${tag})`;
};

export const step = (action) => {
  if (action === "TickClock") return "clock ticks";
  if (action === "HitQuota") return "server hits 50 MB quota";
  if (action === "NewerClientWrite") return "newer client writes encrypted chunk";
  if (action === "LocalCapture") return "user captures card";
  if (action === "LocalReview") return "user grades card";
  if (action === "UserDelete") return "user deletes card";
  if (action === "LocalEvict") return "device evicts card";
  if (action === "PushStart") return "device starts push";
  if (action === "PushCommitOk") return "bundle push lands on server";
  if (action === "PushCommitFail") return "bundle push fails (offline/quota)";
  if (action === "PushProgressStart") return "quota hit: enter kind=reviews progress lane";
  if (action === "PushProgressCommitOk") return "progress chunk lands on server";
  if (action === "PushProgressCommitFail") return "progress push fails (unmigrated/55 MB/offline)";
  if (action === "PullNext") return "device pulls next chunk";
  if (action === "Compact") return "device compacts and sweeps old rows";
  if (action === "Done") return "bound reached";
  return action;
};
