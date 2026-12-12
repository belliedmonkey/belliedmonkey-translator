#!/usr/bin/env node
// Stop the child this run recorded. Never deletes the evidence directory.
//
//   node .claude/skills/verify-belliedmonkey/cleanup.js .local/verify-belliedmonkey/<run-id>
//
// Only the pid in that directory's pids.json is signaled, and only if its
// command line still matches the command that run.js wrote down. A recycled
// pid is left alone. test:mac's own quit of the installed app is not repeated
// here.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = process.argv[2];
if (!dir) {
  console.error('用法: node .claude/skills/verify-belliedmonkey/cleanup.js <证据目录>');
  process.exit(2);
}
const root = path.resolve(dir);
const pidsPath = path.join(root, 'pids.json');
if (!fs.existsSync(pidsPath)) {
  console.error('没有 pids.json: ' + pidsPath);
  process.exit(1);
}
const pids = JSON.parse(fs.readFileSync(pidsPath, 'utf8'));
const cmdTokens = Array.isArray(pids.command)
  ? pids.command.map((s) => String(s || '').trim()).filter(Boolean)
  : [];

function matchesCommand(line, tokens) {
  if (!line || !tokens.length) return false;
  const bin = path.basename(tokens[0]);
  if (!bin || !line.includes(bin)) return false;
  if (tokens.length === 1) return true;
  return tokens.slice(1).every((arg) => {
    const base = path.basename(arg);
    return line.includes(arg) || (base && line.includes(base));
  });
}

function cmdline(pid) {
  const proc = '/proc/' + pid + '/cmdline';
  try {
    return fs.readFileSync(proc, 'utf8').replace(/\0/g, ' ').trim();
  } catch (_) {}
  const r = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  return (r.stdout || '').trim() || null;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (_) { return false; }
}

const pid = pids.child;
let action = 'child already exited';
if (pid && pid !== process.pid && pid > 1 && alive(pid)) {
  const line = cmdline(pid) || '';
  if (matchesCommand(line, cmdTokens)) {
    try { process.kill(-pid, 'SIGTERM'); } catch (_) {
      try { process.kill(pid, 'SIGTERM'); } catch (_) {}
    }
    action = 'sent SIGTERM to ' + pid;
  } else {
    action = 'pid ' + pid + ' is alive but its command line does not match; left it alone';
  }
}

const files = fs.readdirSync(root);
console.log(JSON.stringify({
  evidence: root,
  action,
  files,
  deleted: false,
}, null, 2));
