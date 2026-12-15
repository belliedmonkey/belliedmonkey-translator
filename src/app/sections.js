// src/app/sections.js — single source of truth for the 7 mutually exclusive top-level <section>s.
export const TOP_SECTIONS = [
  'signed-in',
  'signed-out',
  'review-view',
  'app-listen',
  'app-docs',
  'app-drive',
  'app-settings',
];

export function hideAllSections(doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d) return;
  for (const id of TOP_SECTIONS) {
    const node = d.getElementById(id);
    if (node) node.hidden = true;
  }
}

export function showOnlySection(docOrKeep, maybeKeep) {
  const doc = typeof docOrKeep === 'string'
    ? (typeof document !== 'undefined' ? document : null)
    : docOrKeep;
  const keepId = typeof docOrKeep === 'string' ? docOrKeep : maybeKeep;
  if (!doc) return;
  for (const id of TOP_SECTIONS) {
    const node = doc.getElementById(id);
    if (node) node.hidden = id !== keepId;
  }
}

export function visibleTopSections(doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d) return [];
  return TOP_SECTIONS.filter((id) => {
    const node = d.getElementById(id);
    return !!(node && !node.hidden);
  });
}
