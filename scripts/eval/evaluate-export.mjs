#!/usr/bin/env node
// 在仓库根目录运行：node scripts/eval/evaluate-export.mjs <video.mp4> [--brief <id>] [--json]
// 仅依赖随包或环境变量指定的 LGPL ffmpeg / ffprobe，对导出成片执行客观质量体检。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  analyzeGrayFrames,
  analyzeStereoPcmBuffer,
  evaluateAgainstBrief,
  parseH264VuiRec709,
} from './evaluate-export-metrics.mjs';

const SCAN_W = 160;
const SCAN_H = 90;
const MAX_BUFFER = 64 * 1024 * 1024;

function resolveBinaries() {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const bundledFfmpeg = resolve(
    'apps/desktop/vendor/ffmpeg',
    `${process.platform}-${process.arch}`,
    `ffmpeg${ext}`,
  );
  const ffmpeg = process.env.LINETEST_FFMPEG_PATH ?? bundledFfmpeg;
  const ffprobe = process.env.LINETEST_FFPROBE_PATH ?? join(dirname(ffmpeg), `ffprobe${ext}`);
  if (!existsSync(ffmpeg)) throw new Error(`找不到 ffmpeg：${ffmpeg}`);
  if (!existsSync(ffprobe)) throw new Error(`找不到 ffprobe：${ffprobe}`);
  return { ffmpeg, ffprobe };
}

function runTool(bin, args, asBuffer = false) {
  const result = spawnSync(bin, args, {
    encoding: asBuffer ? undefined : 'utf8',
    maxBuffer: MAX_BUFFER,
  });
  if (result.error) throw result.error;
  return result;
}

function parseFraction(rate) {
  if (!rate) return 0;
  const [num, den = '1'] = String(rate).split('/');
  const n = Number(num);
  const d = Number(den);
  return Number.isFinite(n) && Number.isFinite(d) && d > 0 ? n / d : 0;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function probeMedia(ffprobe, mediaPath) {
  const res = runTool(ffprobe, [
    '-v',
    'error',
    '-show_entries',
    'format=duration:stream=index,codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,pix_fmt,color_space,color_primaries,color_transfer,color_range,duration,channels,sample_rate',
    '-of',
    'json',
    mediaPath,
  ]);
  if (res.status !== 0) throw new Error(`ffprobe 失败：${res.stderr || res.stdout}`);
  const parsed = JSON.parse(res.stdout);
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  if (!video) throw new Error('目标文件不包含视频流');
  const formatDur = Number(parsed.format?.duration ?? 0);
  return { video, audio, formatDur };
}

function auditAudioTrack(ffmpeg, mediaPath) {
  const ebu = runTool(ffmpeg, [
    '-hide_banner',
    '-nostats',
    '-i',
    mediaPath,
    '-vn',
    '-af',
    'ebur128=peak=true',
    '-f',
    'null',
    '-',
  ]);
  const lufsMatch = ebu.stderr.match(/Integrated loudness:[\s\S]*?\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/);
  const peakMatch = ebu.stderr.match(/True peak:[\s\S]*?\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/);
  const pcm = runTool(
    ffmpeg,
    ['-v', 'error', '-i', mediaPath, '-vn', '-ac', '2', '-ar', '48000', '-f', 'f32le', 'pipe:1'],
    true,
  );
  const quality = analyzeStereoPcmBuffer(pcm.stdout, 48000);
  return {
    ...(lufsMatch ? { lufs: Number(lufsMatch[1]) } : {}),
    ...(peakMatch ? { truePeakDb: Number(peakMatch[1]) } : {}),
    ...quality,
  };
}

function auditVisualTrack(ffmpeg, mediaPath, srcFps) {
  const black = runTool(ffmpeg, [
    '-hide_banner',
    '-nostats',
    '-i',
    mediaPath,
    '-an',
    '-vf',
    'blackdetect=d=0.1:pix_th=0.05',
    '-f',
    'null',
    '-',
  ]);
  const blackSegments = [];
  for (const match of black.stderr.matchAll(
    /black_start:(\d+(?:\.\d+)?)\s+black_end:(\d+(?:\.\d+)?)\s+black_duration:(\d+(?:\.\d+)?)/g,
  )) {
    blackSegments.push({
      startSec: round2(Number(match[1])),
      endSec: round2(Number(match[2])),
      durationSec: round2(Number(match[3])),
    });
  }
  const scanFps = Math.max(1, Math.min(30, Math.round(srcFps || 30)));
  const raw = runTool(
    ffmpeg,
    [
      '-v',
      'error',
      '-i',
      mediaPath,
      '-an',
      '-vf',
      `fps=${scanFps},scale=${SCAN_W}:${SCAN_H}:flags=area,format=gray`,
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    true,
  );
  const frameStats = analyzeGrayFrames(raw.stdout, SCAN_W, SCAN_H, scanFps);
  return { scanFps, blackSegments, ...frameStats };
}

function auditVideoColor(ffmpeg, mediaPath, video) {
  const colorTagsOk =
    video.color_space === 'bt709' &&
    video.color_primaries === 'bt709' &&
    video.color_transfer === 'bt709' &&
    video.color_range === 'tv';
  let vui = { present: false, ok: false };
  if (video.codec_name === 'h264') {
    const trace = runTool(ffmpeg, [
      '-v',
      'info',
      '-i',
      mediaPath,
      '-c:v',
      'copy',
      '-bsf:v',
      'trace_headers',
      '-frames:v',
      '1',
      '-f',
      'null',
      '-',
    ]);
    vui = parseH264VuiRec709(trace.stderr);
  }
  return { colorTagsOk, vui };
}

function parseCliArgs(argv) {
  let mediaPath;
  let briefId;
  let briefsPath = resolve('evals/briefs.json');
  let asJson = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') asJson = true;
    else if (arg === '--brief') briefId = argv[++i];
    else if (arg === '--briefs') briefsPath = resolve(argv[++i] ?? briefsPath);
    else if (!arg.startsWith('-') && !mediaPath) mediaPath = resolve(arg);
  }
  return { mediaPath, briefId, briefsPath, asJson };
}

function loadBrief(briefsPath, briefId) {
  if (!briefId) return undefined;
  const data = JSON.parse(readFileSync(briefsPath, 'utf8'));
  const brief = data.briefs?.find((item) => item.id === briefId);
  if (!brief) throw new Error(`在 ${briefsPath} 中找不到基准题：${briefId}`);
  return brief;
}

function printHumanSummary(report) {
  const v = report.video;
  const a = report.audio;
  console.log(`成片体检：${report.file}`);
  console.log(
    `  视频：${v.width}x${v.height} @ ${v.fps}fps，${v.durationSec}s，${v.codec} (${v.pixFmt})，Rec.709=${v.colorTagsOk}，VUI=${vuiLabel(v.vui)}`,
  );
  console.log(
    a.present
      ? `  音频：${a.lufs ?? 'n/a'} LUFS，TruePeak ${a.truePeakDb ?? 'n/a'} dBTP，单声道折合衰减 ${a.monoFoldDropDb} dB，尾段峰值 ${a.tailPeakDb} dBFS`
      : '  音频：无音频轨',
  );
  console.log(
    `  画面：黑屏 ${report.visual.blackSegments.length} 段，4×4 局部爆闪 ${report.visual.localFlashes.length} 处，最长停滞 ${report.visual.pacing.maxLullSec}s`,
  );
  for (const check of report.checks) {
    console.log(`  [${check.status.toUpperCase()}] ${check.id}: ${check.detail}`);
  }
}

function vuiLabel(vui) {
  return vui.present ? String(vui.ok) : 'n/a';
}

function buildReport(mediaPath, bins, brief) {
  const { video, audio, formatDur } = probeMedia(bins.ffprobe, mediaPath);
  const fps = round2(parseFraction(video.avg_frame_rate) || parseFraction(video.r_frame_rate));
  const videoDur = round2(Number(video.duration ?? formatDur));
  const audioDur = audio ? round2(Number(audio.duration ?? formatDur)) : 0;
  const color = auditVideoColor(bins.ffmpeg, mediaPath, video);
  const audioReport = audio
    ? { present: true, durationSec: audioDur, ...auditAudioTrack(bins.ffmpeg, mediaPath) }
    : { present: false, durationSec: 0, monoFoldDropDb: 0, tailPeakDb: -120, tailAbrupt: false };
  const visual = auditVisualTrack(bins.ffmpeg, mediaPath, fps);
  const report = {
    file: mediaPath,
    avDriftSec: audio ? round2(Math.abs(videoDur - audioDur)) : 0,
    video: {
      codec: video.codec_name,
      pixFmt: video.pix_fmt,
      width: Number(video.width),
      height: Number(video.height),
      fps,
      durationSec: videoDur,
      colorSpace: video.color_space,
      colorPrimaries: video.color_primaries,
      colorTransfer: video.color_transfer,
      colorRange: video.color_range,
      ...color,
    },
    audio: audioReport,
    visual,
    checks: [],
  };
  if (brief) report.checks = evaluateAgainstBrief(report, brief);
  return report;
}

function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli.mediaPath) {
    console.error(
      '用法：node scripts/eval/evaluate-export.mjs <video.mp4> [--brief <id>] [--briefs <path>] [--json]',
    );
    process.exitCode = 2;
    return;
  }
  const bins = resolveBinaries();
  const brief = loadBrief(cli.briefsPath, cli.briefId);
  const report = buildReport(cli.mediaPath, bins, brief);
  if (cli.asJson) console.log(JSON.stringify(report, null, 2));
  else printHumanSummary(report);
  if (report.checks.some((item) => item.status === 'fail')) process.exitCode = 1;
}

main();
