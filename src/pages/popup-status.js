// pages/popup-status.js — BEL-500：弹窗启动同步当前页翻译态的纯判据。
//
// 根因：popup.jsx React 迁移时 boot useEffect 调了 sendToPage('getPageStatus')
// 并 setPageStatus(st)，却漏了把 st.enabled 同步到 pageTranslated，导致用户通过
// 页内悬浮球（#mt-fab）翻译后，再点工具栏弹窗仍显示「未翻译 / 翻译本页」。
//
// 竞态防线：页面含 iframe 时 getPageStatus 会等 300ms 探针才回包；若用户在回包前
// 已主动点按 #btn-translate 并完成切换（userToggled === true），晚到的启动回包
// 不得把用户刚切好的状态盖回去。
export function syncBootTranslated(pageStatus, opts) {
  const o = opts || {};
  if (o.userToggled) return Boolean(o.current);
  return Boolean(pageStatus && pageStatus.enabled);
}
