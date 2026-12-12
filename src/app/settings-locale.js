// Small, pure runtime boundary for the Settings row values that used to be
// captured in React state / command-side output.  Keeping the derivation here
// makes the English ↔ 中文 transition testable without faking a browser.
//
// `uiLangText` / `targetLangText` are the labels already shown by the two
// <select>s; `followLabel` and `quotaTitle` come from the active PageText t().
// The caller supplies the current PageText translation function so the values
// are always in the same locale as the visible Settings tree.
export default function settingsLocaleText(t, opts = {}) {
  const uiLangText = opts.uiLangText || t('ui_lang_auto', '跟随系统');
  const targetLangText = opts.targetLang
    ? (opts.targetLangText || opts.targetLang)
    : t('settings_value_follow', '跟随界面语言');
  // BEL-353：括号内必须是具体被跟随的语种名（如「简体中文」/「English」），绝不可把
  // 「跟随界面语言」本身再塞进括号拼出「跟随界面语言（跟随界面语言）」。
  const followLang = opts.followLangLabel || uiLangText;
  const followLabel = t('target_lang_follow', '跟随界面语言（{lang}）')
    .replace('{lang}', followLang);
  const quotaTitle = t('grant_title', '免费额度');
  return { uiLangText, targetLangText, followLabel, quotaTitle };
}
