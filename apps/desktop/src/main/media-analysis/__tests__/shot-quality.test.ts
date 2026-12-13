import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Shot } from '@linetest/contracts';
import { expect, it } from 'vitest';
import {
  testFfmpeg,
  fakeAnalysisBinary,
  expectReaped,
} from '../../__tests__/asset-analysis-fixtures.js';
import { analyzeShotQuality } from '../shot-quality.js';
import { detectShots } from '../shot-detection.js';

const stable = 'testsrc=size=640x360:rate=30:duration=2';
const randomCrop =
  "testsrc=size=720x440:rate=30:duration=2,crop=640:360:'random(1)*80':'random(2)*80'";
const pan = "testsrc=size=960x360:rate=30:duration=2,crop=640:360:'5*n':0";

async function analyzeSources(sources: string[], shots?: Shot[]) {
  if (!testFfmpeg) throw new Error('缺少测试用 FFmpeg');
  const root = mkdtempSync(join(tmpdir(), 'lt-quality-'));
  try {
    const path = join(root, 'shots.mp4');
    const graph =
      sources.map((_, i) => '[' + i + ':v]').join('') + 'concat=n=' + sources.length + ':v=1:a=0';
    execFileSync(testFfmpeg, [
      '-nostdin',
      '-loglevel',
      'error',
      ...sources.flatMap((src) => ['-f', 'lavfi', '-i', src + ',format=yuv420p']),
      '-filter_complex',
      graph,
      '-c:v',
      'mpeg4',
      '-q:v',
      '3',
      path,
    ]);
    const ranges = shots ?? (await detectShots(testFfmpeg, path));
    return await analyzeShotQuality(testFfmpeg, path, ranges, new AbortController().signal);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.skipIf(!testFfmpeg)('真实切镜后按镜头独立识别清晰、近黑、失焦、过曝与匀速运镜', async () => {
  const quality = await analyzeSources([
    stable,
    'color=0x050505:s=640x360:r=30:d=2',
    stable + ',gblur=sigma=12',
    'color=white:s=640x360:r=30:d=2',
    pan,
  ]);
  expect(quality.map((q) => q.sampleCount)).toEqual([20, 20, 20, 20, 20]);
  expect(quality[0]?.laplacianVariance).toBeGreaterThan(500);
  expect(quality[1]?.shadowClipRatio).toBeGreaterThan(0.95);
  expect(quality[2]?.laplacianVariance).toBeLessThan(9);
  expect(quality[3]?.highlightClipRatio).toBeGreaterThan(0.95);
  expect(quality[4]?.shakePx).toBeLessThan(1);
  expect(quality).toMatchObject([
    { grade: 'good', issues: [] },
    { grade: 'bad', issues: ['dark', 'unusable'] },
    { grade: 'bad', issues: ['blurry', 'unusable'] },
    { grade: 'bad', issues: ['overexposed', 'unusable'] },
    { grade: 'good', issues: [] },
  ]);
});

it.skipIf(!testFfmpeg)('逐帧伪随机裁切的剧烈抖动达到废片阈值', async () => {
  const quality = await analyzeSources([randomCrop]);
  expect(quality.length).toBeGreaterThan(0);
  for (const shot of quality) {
    expect(shot).toMatchObject({ grade: 'bad', issues: ['shaky', 'unusable'] });
    expect(shot.shakePx).toBeGreaterThan(6);
  }
});

it.skipIf(!testFfmpeg)('偏软和模糊分档，偶尔失焦不排除整段', async () => {
  const quality = await analyzeSources(
    [stable + ',gblur=sigma=6', stable + ',gblur=sigma=8', stable + ',gblur=sigma=20', stable],
    [
      { index: 0, startTick: 0, endTick: 120000, score: 0 },
      { index: 1, startTick: 120000, endTick: 240000, score: 0 },
      { index: 2, startTick: 240000, endTick: 480000, score: 0 },
    ],
  );
  expect(quality).toMatchObject([
    { grade: 'warn', issues: ['blurry'] },
    { grade: 'bad', issues: ['blurry'] },
    { grade: 'good', issues: [] },
  ]);
});

it.skipIf(!testFfmpeg)('固定机位的暗部噪点不应被当成全局位移', async () => {
  const quality = await analyzeSources([
    'color=0x252525:s=640x360:r=30:d=2,noise=alls=18:allf=t+u',
  ]);
  expect(quality).toMatchObject([{ grade: 'warn', issues: ['dark'] }]);
});

it.skipIf(process.platform === 'win32')('中途取消会回收抽帧进程，不返回部分结果', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-quality-'));
  const abort = new AbortController();
  try {
    const fake = fakeAnalysisBinary(root, 'hold');
    const pending = analyzeShotQuality(
      fake.command,
      fake.command,
      [{ index: 0, startTick: 0, endTick: 60000, score: 0 }],
      abort.signal,
    );
    const pid = await fake.pid();
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expectReaped(pid);
  } finally {
    abort.abort();
    rmSync(root, { recursive: true, force: true });
  }
});
