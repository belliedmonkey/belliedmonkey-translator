// agent/credentials.js — which engine path can run an agent tool.
//
// BEL-523 (v1.26.0): CLI / Agent / MCP surfaces converge on the authenticated
// BelliedMonkey hosted grant & subscription path only. Third-party API keys,
// host subscription env tokens, and custom-key fallbacks are not accepted here;
// custom API keys remain exclusively in the Chrome Web Extension.
'use strict';

function resolveCredential(input) {
  const readiness = (input && input.readiness) || {};
  if (readiness.grant === true) {
    return { kind: 'grant', via: 'grant', host: '', provider: '' };
  }
  return { kind: 'none', via: '', host: '', provider: '' };
}

// All cloud agent actions require an authenticated BelliedMonkey account.
function runsWithoutAccount() {
  return false;
}

function engineReady(cred) {
  return !!(cred && cred.kind === 'grant');
}

function publicAuth(cred) {
  const c = cred && cred.kind === 'grant'
    ? cred
    : { kind: 'none', via: '', host: '', provider: '' };
  return { kind: c.kind, via: c.via, host: c.host, provider: c.provider };
}

module.exports = {
  resolveCredential,
  runsWithoutAccount,
  engineReady,
  publicAuth,
};
