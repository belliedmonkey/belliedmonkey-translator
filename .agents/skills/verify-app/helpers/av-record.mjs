#!/usr/bin/env node
// .agents/skills/verify-app/helpers/av-record.mjs
// Synchronized Video + Audio capture and automated honesty/sensory pre-audit.
// Uses macOS screencapture (-v -A/-g) + caffeinate + ffmpeg/ffprobe.
// Never kills unrelated processes by name; tracks its own PID in <out>/recorder.json.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function usage() {
  console.log(`Usage:
  av-record.mjs start   --out <dir> [--audio system|mic|both|none] [--window <wid>] [--rect <x,y,w,h>] [--max-sec <N>] [--no-clicks] [--label <name>]
  av-record.mjs stop    --out <dir> [--fps <N>] [--expect-audio|--no-expect-audio] [--expect-motion] [--max-width <px>]
  av-record.mjs inspect --out <dir> [--video <path>] [--fps <N>] [--expect-audio|--no-expect-audio] [--expect-motion] [--max-width <px>]
  av-record.mjs status  --out <dir>

Audio modes (macOS 15+ / 27):
  system  Clean 48kHz stereo system audio (-A). Best for macOS App & Chrome Extension (zero mic contention).
  mic     Mac built-in microphone (-g). Best for physical iPhone speaker output without stealing iPhone mic.
  both    System audio + Mac mic (-A -g).
  none    Video only.

Outputs inside <dir> (preserved across harness cleanup):
  raw.mov                     Original recording
  review.mp4                  H.264+AAC <=1280px clip ready for multimodal read_file watching & listening
  audio.m4a                   Extracted audio track (when audio present)
  audio-waveform.png          Visual waveform timeline to spot silence/clipping/overlaps
  contact-sheet.png           Timestamped 4xN frame strip for fast visual sweep
  frames/frame_0000.png       Frame-0 honesty frame (DEV-10)
  frames/f_NNNN.png           fps=2 sequential frames (DEV-02)
  av-report.json              Machine-readable stream, brightness, motion, loudness, silence & anomaly flags
  sensory-audit-template.md   Blank rubric for independent Stage-B sensory review`);
}

function parseArgs(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help') { usage(); process.exit(0); }
  const opts = {
    cmd,
    out: null,
    audio: 'system',
    window: null,
    rect: null,
    maxSec: 240,
    clicks: true,
    label: '',
    video: null,
    fps: 2,
    expectAudio: null,
    expectMotion: false,
    maxWidth: 1280,
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { usage(); process.exit(0); }
    else if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a === '--audio') opts.audio = argv[++i];
    else if (a === '--window') opts.window = argv[++i];
    else if (a === '--rect') opts.rect = argv[++i];
    else if (a === '--max-sec') opts.maxSec = Number(argv[++i]);
    else if (a === '--no-clicks') opts.clicks = false;
    else if (a === '--label') opts.label = argv[++i] || '';
    else if (a === '--video') opts.video = path.resolve(argv[++i]);
    else if (a === '--fps') opts.fps = Number(argv[++i]);
    else if (a === '--expect-audio') opts.expectAudio = true;
    else if (a === '--no-expect-audio') opts.expectAudio = false;
    else if (a === '--expect-motion') opts.expectMotion = true;
    else if (a === '--max-width') opts.maxWidth = Number(argv[++i]);
    else { console.error(`Unknown arg: ${a}`); process.exit(2); }
  }
  if (!opts.out) { console.error('Missing required --out <dir>'); process.exit(2); }
  return opts;
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function pidMatches(pid, pattern) {
  if (!isPidAlive(pid)) return false;
  const r = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  if (r.status !== 0) return false;
  return pattern.test((r.stdout || '').trim());
}

function checkOutputMuted() {
  const r = spawnSync('osascript', ['-e', 'output muted of (get volume settings)'], { encoding: 'utf8', timeout: 3000 });
  if (r.status !== 0) return null;
  return (r.stdout || '').trim().toLowerCase() === 'true';
}

function run(cmd, args, timeout = 120000) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function md5File(p) {
  return crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
}

function frameStats(pngPath) {
  const r = run('ffmpeg', [
    '-hide_banner', '-i', pngPath,
    '-vf', 'signalstats,metadata=print:file=-',
    '-f', 'null', '-',
  ], 15000);
  const text = r.stdout + '\n' + r.stderr;
  const pick = (k) => {
    const m = text.match(new RegExp(`lavfi\\.signalstats\\.${k}=([0-9.-]+)`));
    return m ? Number(m[1]) : null;
  };
  return { ymin: pick('YMIN'), yavg: pick('YAVG'), ymax: pick('YMAX') };
}

async function cmdStart(opts) {
  if (!['system', 'mic', 'both', 'none'].includes(opts.audio)) {
    console.error(`Invalid --audio: ${opts.audio}`);
    process.exit(2);
  }
  fs.mkdirSync(opts.out, { recursive: true });
  const statePath = path.join(opts.out, 'recorder.json');
  if (fs.existsSync(statePath)) {
    const prev = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (isPidAlive(prev.pid)) {
      console.error(`Recorder already active in ${opts.out} (pid=${prev.pid}). Stop it first.`);
      process.exit(1);
    }
  }

  const rawPath = path.join(opts.out, 'raw.mov');
  if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);

  // Note: macOS screencapture -v combined with -V <sec> ABORTS and discards the file on SIGINT.
  // Omit -V so `stop` can cleanly finalize via SIGINT, and enforce --max-sec with a SIGINT watchdog.
  const scArgs = ['-v', '-x'];
  if (opts.clicks) scArgs.push('-k');
  if (opts.audio === 'system') scArgs.push('-A');
  else if (opts.audio === 'mic') scArgs.push('-g');
  else if (opts.audio === 'both') scArgs.push('-A', '-g');

  let scope = 'main_display';
  if (opts.window) {
    scArgs.push('-l', String(opts.window));
    scope = `window:${opts.window}`;
  } else if (opts.rect) {
    scArgs.push('-R', String(opts.rect));
    scope = `rect:${opts.rect}`;
  } else {
    scArgs.push('-m');
  }
  scArgs.push(rawPath);

  const errLogPath = path.join(opts.out, 'recorder.stderr.log');
  const errFd = fs.openSync(errLogPath, 'w');
  const sc = spawn('screencapture', scArgs, {
    detached: true,
    stdio: ['ignore', errFd, errFd],
  });
  sc.unref();
  fs.closeSync(errFd);

  // Keep display awake for the exact lifetime of screencapture (DEV-09 / §0.4.0)
  const caf = spawn('caffeinate', ['-d', '-u', '-w', String(sc.pid)], {
    detached: true,
    stdio: 'ignore',
  });
  caf.unref();

  // Safety cap watchdog: sends clean SIGINT after maxSec so abandoned runs never fill disk
  const watchdog = spawn('/bin/sh', ['-c', 'sleep "$MAX"; kill -INT "$SC" 2>/dev/null'], {
    detached: true,
    stdio: 'ignore',
    env: { PATH: process.env.PATH || '/usr/bin:/bin', MAX: String(opts.maxSec), SC: String(sc.pid) },
  });
  watchdog.unref();

  await sleep(600);
  if (!isPidAlive(sc.pid)) {
    if (isPidAlive(watchdog.pid)) { try { process.kill(watchdog.pid, 'SIGTERM'); } catch {} }
    const errText = fs.existsSync(errLogPath) ? fs.readFileSync(errLogPath, 'utf8').trim() : '';
    console.error(`screencapture exited immediately (pid=${sc.pid}). stderr: ${errText || '(empty)'}`);
    process.exit(1);
  }

  const outputMuted = opts.audio !== 'none' ? checkOutputMuted() : false;
  if (outputMuted === true) {
    console.error('[WARN] Host audio output is muted (SUP-08). `screencapture -A` records silent -91 dB while muted; temporarily unmute during capture and restore volume 88 + muted=true afterward.');
  }

  const state = {
    pid: sc.pid,
    caffeinatePid: caf.pid,
    watchdogPid: watchdog.pid,
    startedAt: new Date().toISOString(),
    stoppedAt: null,
    audioMode: opts.audio,
    outputMutedAtStart: outputMuted,
    scope,
    clicks: opts.clicks,
    maxSec: opts.maxSec,
    label: opts.label,
    rawPath,
    command: ['screencapture', ...scArgs],
  };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  console.log(JSON.stringify({ ok: true, ...state }, null, 2));
}

async function cmdStatus(opts) {
  const statePath = path.join(opts.out, 'recorder.json');
  if (!fs.existsSync(statePath)) {
    console.log(JSON.stringify({ ok: true, active: false, outDir: opts.out }, null, 2));
    return;
  }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  console.log(JSON.stringify({
    ok: true,
    active: isPidAlive(state.pid),
    ...state,
    rawExists: fs.existsSync(state.rawPath),
    rawBytes: fs.existsSync(state.rawPath) ? fs.statSync(state.rawPath).size : 0,
  }, null, 2));
}

async function cmdStop(opts) {
  const statePath = path.join(opts.out, 'recorder.json');
  if (!fs.existsSync(statePath)) {
    console.error(`No recorder.json found in ${opts.out}`);
    process.exit(1);
  }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));

  // Verify command lines before signaling so reused OS PIDs are never signaled
  if (pidMatches(state.pid, /screencapture/)) {
    try { process.kill(state.pid, 'SIGINT'); } catch {}
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline && isPidAlive(state.pid)) {
      await sleep(150);
    }
    if (pidMatches(state.pid, /screencapture/)) {
      try { process.kill(state.pid, 'SIGTERM'); } catch {}
      await sleep(500);
    }
  }
  if (pidMatches(state.caffeinatePid, /caffeinate/)) {
    try { process.kill(state.caffeinatePid, 'SIGTERM'); } catch {}
  }
  if (pidMatches(state.watchdogPid, /sleep|sh/)) {
    try { process.kill(state.watchdogPid, 'SIGTERM'); } catch {}
  }

  state.stoppedAt = new Date().toISOString();
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

  // Wait briefly for filesystem flush of raw.mov
  for (let i = 0; i < 15; i++) {
    if (fs.existsSync(state.rawPath) && fs.statSync(state.rawPath).size > 0) break;
    await sleep(200);
  }

  if (opts.expectAudio === null) {
    opts.expectAudio = state.audioMode !== 'none';
  }
  await cmdInspect({ ...opts, video: state.rawPath, _recorderState: state });
}

function writeAuditTemplate(outDir, report) {
  const lines = [
    `# Sensory A/V Audit — ${report.label || path.basename(outDir)}`,
    '',
    `- **Recorded at:** ${report.startedAt || report.inspectedAt}`,
    `- **Audio mode:** \`${report.audioMode || 'unknown'}\` · **Scope:** \`${report.scope || 'unknown'}\``,
    `- **Review clip (watch + listen via \`read_file\`):** \`${report.artifacts.reviewMp4 || 'N/A'}\``,
    `- **Contact sheet:** \`${report.artifacts.contactSheet || 'N/A'}\``,
    `- **Audio waveform:** \`${report.artifacts.waveformPng || 'N/A'}\``,
    `- **Frame-0 honesty check:** \`${report.artifacts.frame0 || 'N/A'}\` (YAVG=${report.video?.frame0Stats?.yavg ?? '?'}, YMAX=${report.video?.frame0Stats?.ymax ?? '?'})`,
    `- **Audio metrics:** mean=${report.audio?.meanVolumeDb ?? 'N/A'} dB, peak=${report.audio?.maxVolumeDb ?? 'N/A'} dB, silence spans=${report.audio?.silences?.length ?? 0}`,
    `- **Automated flags:** ${report.flags.length ? report.flags.join(', ') : 'none'}`,
    '',
    '## Stage A — Functional & State Proof (硬判据)',
    '',
    '- [ ] Frame 0 shows the intended target window (not covered / locked / wrong app)',
    '- [ ] Feature map steps completed through real user UI',
    '- [ ] Read-only state / storage / network cross-check verified',
    '',
    '## Stage B — Independent Sensory A/V Inspection (看片 + 听片巡检)',
    '',
    'Inspect `review.mp4` (and zoomed `frames/f_*.png` + `audio-waveform.png`) with a fresh read-only reviewer:',
    '',
    '| Category | Check | Status (OK / Issue / N/A) | Timestamp & Observation |',
    '|---|---|---|---|',
    '| 1. Visual & Layout | Flicker, white flash, clipped/overflow text, overlapping controls, contrast, narrow/wide jump | | |',
    '| 2. Feedback & Re-entry | Click lag, missing loading/disabled state (UX-02/03/04), silent no-op, generic error | | |',
    '| 3. State & Navigation | Back/switch drops state, language pair jumps, leftover floating bar/Now Playing card | | |',
    '| 4. Audio Quality | TTS head/tail clipping, overlapping voices, distortion, unexpected silence, unnatural pacing | | |',
    '| 5. A/V Sync & Latency | Subtitle/translation lag vs speech, echo self-trigger loop, captions drifting out of sync | | |',
    '| 6. Cleanup & Interference | Audio keeps playing after stop, focus steal, fullscreen occlusion, host webpage broken (UX-15) | | |',
    '',
    '## Findings (log every anomaly — even if functional assertions passed)',
    '',
    '<!-- Format: - [severity: blocker|annoyance|polish] [mm:ss-mm:ss] [visual|audio|av-sync] What was seen/heard + frame path -->',
    '',
  ];
  const p = path.join(outDir, 'sensory-audit-template.md');
  fs.writeFileSync(p, lines.join('\n'));
  return p;
}

async function cmdInspect(opts) {
  const statePath = path.join(opts.out, 'recorder.json');
  const recState = opts._recorderState || (fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {});
  const videoPath = opts.video || recState.rawPath || path.join(opts.out, 'raw.mov');
  const expectAudio = opts.expectAudio !== null ? opts.expectAudio : (recState.audioMode && recState.audioMode !== 'none');

  const flags = [];
  const artifacts = { rawVideo: videoPath };
  const report = {
    ok: true,
    outDir: opts.out,
    label: opts.label || recState.label || '',
    startedAt: recState.startedAt || null,
    stoppedAt: recState.stoppedAt || null,
    inspectedAt: new Date().toISOString(),
    audioMode: recState.audioMode || 'unknown',
    scope: recState.scope || 'unknown',
    video: null,
    audio: null,
    artifacts,
    flags,
  };

  if (!fs.existsSync(videoPath) || fs.statSync(videoPath).size === 0) {
    flags.push('VIDEO_MISSING');
    report.ok = false;
    fs.writeFileSync(path.join(opts.out, 'av-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    process.exit(1);
  }

  // 1. ffprobe streams
  const probe = run('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', videoPath], 20000);
  if (!probe.ok) {
    flags.push('VIDEO_CORRUPT');
    report.ok = false;
    fs.writeFileSync(path.join(opts.out, 'av-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    process.exit(1);
  }
  const probed = JSON.parse(probe.stdout);
  const vStream = (probed.streams || []).find((s) => s.codec_type === 'video');
  const aStream = (probed.streams || []).find((s) => s.codec_type === 'audio');
  const durationSec = Number(vStream?.duration || probed.format?.duration || 0);

  if (!vStream || durationSec < 0.3) {
    flags.push('VIDEO_MISSING');
  } else {
    report.video = {
      codec: vStream.codec_name,
      width: vStream.width,
      height: vStream.height,
      durationSec: Number(durationSec.toFixed(2)),
    };
  }

  // 2. Frame extraction (Frame-0 + fps sequential frames + contact sheet)
  const framesDir = path.join(opts.out, 'frames');
  fs.mkdirSync(framesDir, { recursive: true });
  for (const old of fs.readdirSync(framesDir)) {
    if (old.endsWith('.png')) fs.unlinkSync(path.join(framesDir, old));
  }

  const frame0Path = path.join(framesDir, 'frame_0000.png');
  const t0 = durationSec > 0.4 ? '0.2' : '0';
  run('ffmpeg', ['-hide_banner', '-y', '-ss', t0, '-i', videoPath, '-frames:v', '1', frame0Path], 30000);

  // Cap total extracted frames at 180 by lowering fps on very long videos unless small
  const effectiveFps = durationSec * opts.fps > 180 ? Number((180 / Math.max(durationSec, 1)).toFixed(3)) : opts.fps;
  run('ffmpeg', [
    '-hide_banner', '-y', '-i', videoPath,
    '-vf', `fps=${effectiveFps},scale='min(${opts.maxWidth},iw)':-2`,
    path.join(framesDir, 'f_%04d.png'),
  ], 90000);

  const seqFrames = fs.readdirSync(framesDir).filter((f) => /^f_\d+\.png$/.test(f)).sort();
  artifacts.framesDir = framesDir;
  artifacts.frameCount = seqFrames.length;

  if (fs.existsSync(frame0Path)) {
    artifacts.frame0 = frame0Path;
    const f0Stats = frameStats(frame0Path);
    if (report.video) report.video.frame0Stats = f0Stats;
    const spread = (f0Stats.ymax ?? 0) - (f0Stats.ymin ?? 0);
    if ((f0Stats.yavg !== null && f0Stats.yavg < 3) || spread < 5) {
      flags.push('BLACK_OR_LOCKED_FRAME0');
    }
  } else {
    flags.push('FRAME0_EXTRACT_FAILED');
  }

  if (seqFrames.length >= 2) {
    const firstHash = md5File(path.join(framesDir, seqFrames[0]));
    const midHash = md5File(path.join(framesDir, seqFrames[Math.floor(seqFrames.length / 2)]));
    const lastHash = md5File(path.join(framesDir, seqFrames[seqFrames.length - 1]));
    const motionDetected = !(firstHash === midHash && midHash === lastHash);
    if (report.video) {
      report.video.motionDetected = motionDetected;
      report.video.effectiveFps = effectiveFps;
    }
    if (opts.expectMotion && !motionDetected) {
      flags.push('FROZEN_VIDEO');
    }

    // Contact sheet (up to 16 evenly spaced thumbnails in 4xN grid)
    const maxTiles = Math.min(16, seqFrames.length);
    const step = Math.max(1, Math.floor(seqFrames.length / maxTiles));
    const rows = Math.ceil(Math.min(maxTiles, Math.ceil(seqFrames.length / step)) / 4);
    const sheetPath = path.join(opts.out, 'contact-sheet.png');
    const cs = run('ffmpeg', [
      '-hide_banner', '-y', '-i', videoPath,
      '-vf', `fps=${(maxTiles / Math.max(durationSec, 0.5)).toFixed(3)},scale=320:-2,tile=4x${rows}`,
      '-frames:v', '1', sheetPath,
    ], 60000);
    if (cs.ok && fs.existsSync(sheetPath)) artifacts.contactSheet = sheetPath;
  }

  // 3. Audio honesty + loudness + silence + waveform
  if (!aStream) {
    if (expectAudio) flags.push('AUDIO_STREAM_MISSING');
  } else {
    const vol = run('ffmpeg', ['-hide_banner', '-i', videoPath, '-af', 'volumedetect', '-f', 'null', '-'], 45000);
    const meanM = vol.stderr.match(/mean_volume:\s*([0-9.-]+)\s*dB/);
    const maxM = vol.stderr.match(/max_volume:\s*([0-9.-]+)\s*dB/);
    const meanVolumeDb = meanM ? Number(meanM[1]) : null;
    const maxVolumeDb = maxM ? Number(maxM[1]) : null;

    const sil = run('ffmpeg', ['-hide_banner', '-i', videoPath, '-af', 'silencedetect=n=-45dB:d=1.2', '-f', 'null', '-'], 45000);
    const silences = [];
    let curStart = null;
    for (const line of sil.stderr.split('\n')) {
      const s = line.match(/silence_start:\s*([0-9.]+)/);
      if (s) curStart = Number(s[1]);
      const e = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
      if (e) {
        silences.push({ startSec: curStart ?? 0, endSec: Number(e[1]), durationSec: Number(e[2]) });
        curStart = null;
      }
    }
    if (curStart !== null) {
      silences.push({ startSec: curStart, endSec: Number(durationSec.toFixed(2)), durationSec: Number((durationSec - curStart).toFixed(2)) });
    }

    report.audio = {
      codec: aStream.codec_name,
      sampleRate: Number(aStream.sample_rate || 0),
      channels: Number(aStream.channels || 0),
      durationSec: Number(Number(aStream.duration || durationSec).toFixed(2)),
      meanVolumeDb,
      maxVolumeDb,
      silences,
    };

    if (expectAudio && (maxVolumeDb === null || maxVolumeDb <= -70)) {
      flags.push('AUDIO_SILENT');
    }
    if (maxVolumeDb !== null && maxVolumeDb >= -0.3) {
      flags.push('AUDIO_CLIPPING');
    }

    const audioOut = path.join(opts.out, 'audio.m4a');
    const aEx = run('ffmpeg', ['-hide_banner', '-y', '-i', videoPath, '-vn', '-c:a', 'aac', '-b:a', '128k', audioOut], 45000);
    if (aEx.ok && fs.existsSync(audioOut)) artifacts.audioM4a = audioOut;

    const waveOut = path.join(opts.out, 'audio-waveform.png');
    const wEx = run('ffmpeg', [
      '-hide_banner', '-y', '-i', videoPath,
      '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=1280x240:colors=#c67139',
      '-frames:v', '1', waveOut,
    ], 45000);
    if (wEx.ok && fs.existsSync(waveOut)) artifacts.waveformPng = waveOut;
  }

  // 4. Review-ready MP4 (scaled H.264 + AAC faststart for multimodal read_file watch+listen)
  const reviewMp4 = path.join(opts.out, 'review.mp4');
  const encArgs = [
    '-hide_banner', '-y', '-i', videoPath,
    '-vf', `scale='min(${opts.maxWidth},iw)':-2`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
  ];
  if (aStream) encArgs.push('-c:a', 'aac', '-b:a', '128k');
  else encArgs.push('-an');
  encArgs.push(reviewMp4);
  const enc = run('ffmpeg', encArgs, 120000);
  if (enc.ok && fs.existsSync(reviewMp4)) {
    artifacts.reviewMp4 = reviewMp4;
    artifacts.reviewMp4Bytes = fs.statSync(reviewMp4).size;
  } else {
    flags.push('REVIEW_MP4_ENCODE_FAILED');
  }

  const hardFailures = new Set(['VIDEO_MISSING', 'VIDEO_CORRUPT', 'BLACK_OR_LOCKED_FRAME0', 'AUDIO_STREAM_MISSING', 'AUDIO_SILENT', 'FROZEN_VIDEO']);
  report.ok = !flags.some((f) => hardFailures.has(f));
  artifacts.auditTemplate = writeAuditTemplate(opts.out, report);

  const reportPath = path.join(opts.out, 'av-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

const opts = parseArgs(process.argv.slice(2));
if (opts.cmd === 'start') cmdStart(opts);
else if (opts.cmd === 'stop') cmdStop(opts);
else if (opts.cmd === 'inspect') cmdInspect(opts);
else if (opts.cmd === 'status') cmdStatus(opts);
else { usage(); process.exit(2); }
