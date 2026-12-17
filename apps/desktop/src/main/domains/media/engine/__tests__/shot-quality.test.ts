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
} from '../../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { analyzeShotQuality } from '../shot-quality.js';
import { detectShots } from '../shot-detection.js';

const stable = 'testsrc=size=640x360:rate=30:duration=2';
const randomCrop =
  "testsrc=size=720x440:rate=30:duration=2,crop=640:360:'random(1)*80':'random(2)*80'";
const pan = "testsrc=size=960x360:rate=30:duration=2,crop=640:360:'5*n':0";

async function analyzeSources(sources: string[], shots?: Shot[]) {
  const analysis = await analyzeRanges(sources, shots);
  return analysis.map((s) => s.quality);
}

async function analyzeRanges(sources: string[], shots?: Shot[]) {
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
    return await analyzeShotQuality(
      testFfmpeg,
      path,
      { shots: ranges },
      new AbortController().signal,
    );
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
  // 切镜器会把剧烈跳变切成不足 15 个样本的短镜头。这里按已知的连续两秒评估持续抖动。
  const quality = await analyzeSources(
    [randomCrop],
    [{ index: 0, startTick: 0, endTick: 120000, score: 0 }],
  );
  expect(quality).toMatchObject([{ grade: 'bad', issues: ['shaky', 'unusable'], sampleCount: 20 }]);
  expect(quality[0]?.shakePx).toBeGreaterThan(6);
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

const flash =
  stable + ",format=yuv420p,geq=lum='min(235,lum(X,Y)+70*mod(floor(N/3),2))':cb=128:cr=128";
it.skipIf(!testFfmpeg)('固定机位爆闪、中心方块运动与缓慢加速的摇镜均不报抖动', async () => {
  const quality = await analyzeSources(
    [
      flash,
      stable +
        ",format=yuv420p,geq=lum='if(between(abs(X-320-90*sin(N)),0,75)*between(Y,90,270),235,lum(X,Y))':cb=128:cr=128",
      "testsrc=size=960x360:rate=30:duration=2,crop=640:360:'0.08*n*n':0",
    ],
    [0, 1, 2].map((index) => ({
      index,
      startTick: index * 120000,
      endTick: (index + 1) * 120000,
      score: 0,
    })),
  );
  for (const shot of quality) expect(shot.issues).not.toContain('shaky');
});

it.skipIf(!testFfmpeg)('白底黑字片尾保留清晰边缘，渐变天空不报失焦', async () => {
  const quality = await analyzeSources([
    'color=white:s=640x360:r=30:d=2,drawbox=220:110:18:140:black:t=fill,drawbox=300:110:18:140:black:t=fill,drawbox=220:170:98:20:black:t=fill,drawbox=380:110:18:140:black:t=fill',
    "nullsrc=s=640x360:r=30:d=2,geq=lum='80+100*Y/H':cb=128:cr=128",
  ]);
  expect(quality[0]?.highlightClipRatio).toBeGreaterThan(0.9);
  expect(quality[0]?.grade).not.toBe('bad');
  expect(quality[1]?.issues).not.toContain('blurry');
});

it.skipIf(!testFfmpeg)('有效样本不足时即使随机抖动也最多提醒', async () => {
  const quality = await analyzeSources(
    [randomCrop],
    [0, 1].map((index) => ({
      index,
      startTick: 60000 * index,
      endTick: 60000 * (index + 1),
      score: 0,
    })),
  );
  for (const shot of quality)
    expect(shot).toMatchObject({ grade: 'warn', issues: ['shaky'], sampleCount: 10 });
});

it.skipIf(!testFfmpeg)('多数帧对因闪光剔除，即便余下两秒持续抖动也不判废', async () => {
  const quality = await analyzeSources(
    [flash, flash, randomCrop],
    [{ index: 0, startTick: 0, endTick: 360000, score: 0 }],
  );
  expect(quality[0]?.shakePx).toBeGreaterThan(6);
  expect(quality).toMatchObject([{ grade: 'warn', issues: ['shaky'] }]);
});

it.skipIf(!testFfmpeg)('天空只有一小段清晰轮廓，全局方差低也不判失焦', async () => {
  const quality = await analyzeSources([
    "nullsrc=s=640x360:r=30:d=2,geq=lum='80+100*Y/H':cb=128:cr=128,drawbox=220:180:60:8:0x444444:t=fill",
  ]);
  expect(quality[0]?.laplacianVariance).toBeLessThan(64);
  expect(quality).toMatchObject([{ grade: 'good', issues: [] }]);
});

it.skipIf(!testFfmpeg)(
  '同镜剔除头尾失焦与中途持续黑场，单帧毛刺不断开，过短片段不推荐',
  async () => {
    const blurred = stable + ',gblur=sigma=12';
    const black = (duration: number) => 'color=black:s=640x360:r=30:d=' + duration;
    const shot = { index: 0, startTick: 0, endTick: 702000, score: 0 };
    const analysis = await analyzeRanges(
      [
        blurred,
        stable,
        black(0.1),
        stable,
        black(1),
        stable,
        black(0.4),
        stable.replace('duration=2', 'duration=0.2'),
        blurred,
      ],
      [shot],
    );
    expect(analysis.map((s) => s.usableRanges)).toEqual([
      [
        { startTick: 120000, endTick: 366000 },
        { startTick: 426000, endTick: 546000 },
      ],
    ]);
  },
);

it.skipIf(!testFfmpeg)('优质镜头保留非整采样边界，持续剧烈抖动的废片不给区间', async () => {
  const analysis = await analyzeRanges(
    [stable, randomCrop],
    [
      { index: 0, startTick: 0, endTick: 23500, score: 0 },
      { index: 1, startTick: 23500, endTick: 120000, score: 0 },
      { index: 2, startTick: 120000, endTick: 240000, score: 0 },
    ],
  );
  expect(analysis.map((s) => s.usableRanges)).toEqual([
    [{ startTick: 0, endTick: 23500 }],
    [{ startTick: 23500, endTick: 120000 }],
    [],
  ]);
});

it.skipIf(!testFfmpeg)('头尾反复横跳时只推荐中间稳定段，计入停下时的最后一次位移残差', async () => {
  // 第 2 秒从右跳回左侧并停下，两次速度差分后到 2.2 秒才完全稳定。第 4 秒再次跳向右侧。
  const source =
    "testsrc=size=720x440:rate=30:duration=6,crop=640:360:'20+40*if(lt(n,60),mod(floor(n/3),2),if(lt(n,120),0,1-mod(floor(n/3),2)))':40";
  const [shot] = await analyzeRanges(
    [source],
    [{ index: 0, startTick: 0, endTick: 360000, score: 0 }],
  );
  expect(shot?.usableRanges).toEqual([{ startTick: 132000, endTick: 240000 }]);
});
