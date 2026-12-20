import { waitForVideo } from '../../../__tests__/fixtures/director-export.js';
import '../../../__tests__/fixtures/node-executable.js';
import { executeVideoTool } from '../../../workbench/director-work-port.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkDocumentSchema } from '@linetest/contracts';
import { evalFrame, prepareWorkScenes } from '@linetest/scene-runtime';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { coreDomain } from '../../../infra/ports.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { runExportPreflight } from '../export-preflight.js';
import { prepareOffscreenFrames } from '../offscreen-renderer.js';
import { overlayPreset, planOverlayExport, visibleNarrationClipIds } from '../overlay-export.js';
import {
  adaptHostExportWork,
  clip,
  createTempTracker,
  fakeFfmpeg,
  makeWork,
  png,
  preset,
  staticScene,
} from './export-test-helpers.js';

const tracker = createTempTracker('lt-overlay-cut-');
const temporary = () => tracker.temporary();

afterEach(() => {
  vi.unstubAllEnvs();
  tracker.cleanup();
});

/** 从 ACP 入口经真实队列和离屏管道，只替换窗口和 FFmpeg 进程。合成旁白故意留有错误指纹。 */
async function overlayHost(cancel = false, missing = false) {
  const root = temporary();
  const directory = join(root, 'work');
  makeWork(directory);
  const ffmpegPath = missing ? join(root, 'missing') : fakeFfmpeg(root, cancel);
  const capture = vi.fn(async (html: string) => {
    expect(html).toContain('background-color:transparent');
    return png;
  });
  const host = new WorkbenchHostController({
    config: new AppConfigStore(join(root, 'config')),
    exportWork: adaptHostExportWork({
      ffmpegPath,
      rasterizer: () => ({ capture, dispose() {} }),
    }),
  });
  await host.dispatch({ type: 'open_work', directory });
  const current = host['current'];
  if (!current) throw new Error('缺少临时作品');
  const request = new AbortController();
  const run = (includeSubtitles?: boolean) =>
    waitForVideo(
      (input) =>
        executeVideoTool(host['ctx'], current, {
          name: 'export_work',
          input,
          signal: request.signal,
        }),
      { kind: 'video', layer: 'overlay', preset, includeSubtitles },
    );
  return { root, dir: join(directory, 'exports'), host, request, run, capture };
}

it('标准 MP4 的旁白判断与实际帧求值一致，包含静音副文，排除空白、非当前候选和透明层', async () => {
  const work = coreDomain.create('字幕', '16:9');
  const voice = work.tracks.find((t) => t.kind === 'voice');
  if (!voice) throw Error('缺少人声轨');
  voice.muted = true;
  const secondary = { kind: 'narration', text: '', secondaryText: '翻译', words: [] };
  const blank = clip('blank', { kind: 'narration', text: ' ', words: [] }, 0, 60000);
  blank.takes.push({
    id: 'b',
    label: '备用',
    payload: { kind: 'narration', text: '备用', words: [] },
  });
  voice.clips.push(
    blank,
    clip('sub', secondary, 0, 60000, {
      aspectOverrides: { '9:16': { opacity: 0 } },
    }),
    clip('short', secondary, 999, 1001),
  );
  for (const aspectRatio of ['16:9', '9:16'] as const) {
    for (const numerator of [30, 60]) {
      const output = { ...preset, aspectRatio, fps: { numerator, denominator: 1 } };
      const target = { ...work, fps: output.fps };
      const prepared = await prepareWorkScenes(target, coreDomain.resolve(target));
      const ids = new Set(
        [0, 1].flatMap((frame) =>
          evalFrame(prepared, frame, output)
            .layers.filter((layer) => layer.opacity > 0)
            .map((layer) => layer.clipId),
        ),
      );
      expect(visibleNarrationClipIds(work, output)).toEqual([...ids]);
    }
  }
});

it('无包装不建文件；字幕可独立导出，沿用主画节点、完整时间轴和作品帧率，忽略音频指纹', async () => {
  const { dir, host, run, capture } = await overlayHost();
  try {
    await expect(run()).rejects.toThrow('没有可导出的包装元素');
    expect(readdirSync(dir)).toEqual([]);
    const result = await run(true);
    expect(result).toMatchObject({
      outputPath: 'exports/___讲解-包装层.mov',
      overlay: { includeSubtitles: true, alpha: 'straight', encoder: 'FFmpeg prores_ks' },
    });
    const encoded = JSON.parse(readFileSync(join(dir, '___讲解-包装层.mov'), 'utf8'));
    expect(encoded.frames).toBe(6);
    expect(encoded.args).toEqual(
      expect.arrayContaining(['30/1', '-an', 'prores_ks', '4444', 'yuva444p10le']),
    );
    expect(capture.mock.calls[0]?.[0]).not.toContain('入场');
    expect(capture.mock.calls.some(([html]) => html.includes('入场'))).toBe(true);
    for (const [html] of capture.mock.calls) {
      expect(html).not.toContain('data-clip-id="still"');
    }
  } finally {
    await host.close();
  }
});

it('透明导出不降级到 WebCodecs', async () => {
  const { dir, host, run, capture } = await overlayHost(false, true);
  try {
    await expect(run(true)).rejects.toThrow('WebCodecs');
    expect(capture).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    await host.close();
  }
});

it('ACP 取消包装导出后终止编码进程并清理临时 MOV', async () => {
  const { root, dir, host, request, run } = await overlayHost(true);
  try {
    const pending = run(true);
    const pidFile = join(root, 'pid');
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 10000 });
    expect(readdirSync(dir)).toEqual([expect.stringMatching(/\.tmp\.mov$/)]);
    request.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(readdirSync(dir)).toEqual([]), { timeout: 10000 });
    expect(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0)).toThrow();
  } finally {
    await host.close();
  }
});

it('竖屏包装按原片节点显示原语与标注并保留主轨时长，独立叠加图片仍参与预检', async () => {
  const work = coreDomain.create('竖版', '9:16');
  const root = temporary();
  work.tracks[0]?.clips.push(
    clip('base', staticScene, 0, 60000, { cues: [{ id: 'enter', atTick: 20000, label: '开始' }] }),
  );
  const overlay = work.tracks[1];
  if (!overlay) throw new Error('缺少叠加轨');
  overlay.clips.push(
    clip('note', staticScene, 0, 20000, {
      anchor: { targetClipId: 'base', cueId: 'enter', offsetTicks: 0 },
      effects: [
        {
          id: 'stamp',
          kind: 'annotation',
          shape: 'stamp',
          label: '确认',
          range: { startTick: 0, endTick: 20000 },
          region: { x: 0.2, y: 0.1, width: 0.5, height: 0.3 },
        },
      ],
    }),
  );
  const output = overlayPreset(work, preset, false);
  expect(output).toMatchObject({ widthPx: 180, heightPx: 320, aspectRatio: '9:16', fps: work.fps });
  const plan = planOverlayExport(work, output);
  const scenes = await prepareOffscreenFrames(
    work,
    { ...output, overlayClipIds: plan.clipIds },
    new AbortController().signal,
    { directory: root, allowExternal: true, overlay: plan },
  );
  expect(scenes.totalFrames).toBe(30);
  expect((await scenes.at(9, 'export')).frame.layers).toEqual([]);
  const { html } = await scenes.at(15, 'export');
  expect(html).toContain('确认');
  expect(html).toContain('本帧保持');
  expect(html).not.toContain('data-clip-id="base"');
  work.assets.push({
    id: 'logo',
    kind: 'image',
    licenseStatus: 'owned',
    sha256: '1'.repeat(64),
    location: { kind: 'archived', path: 'assets/logo.png' },
  });
  overlay.clips.push(clip('logo', { kind: 'media', assetId: 'logo' }, 40000, 60000));
  const preflight = await runExportPreflight(work, root, {
    aspectRatios: ['9:16'],
    overlay: planOverlayExport(work, output),
  });
  expect(preflight.ok).toBe(false);
  expect(preflight.issues).toContainEqual(
    expect.objectContaining({ category: 'missing_asset', targetId: 'logo' }),
  );
});

it('精华版只在切点后的转场窗口额外预检和读取前镜末帧', async () => {
  const root = temporary();
  const directory = join(root, 'work');
  mkdirSync(directory);
  const work = coreDomain.create('仅导出首秒', '16:9');
  work.tracks[0]?.clips.push(
    clip('first', staticScene, 0, 120000),
    clip(
      'second',
      { kind: 'custom_scene', runtime: 'canvas2d', path: 'scenes/lost.ts', props: {} },
      120000,
      180000,
    ),
    clip('third', staticScene, 180000, 240000),
    clip('fourth', { kind: 'media', assetId: 'image' }, 240000, 300000),
  );
  for (const kind of ['image', 'audio'] as const) {
    work.assets.push({
      id: kind,
      kind,
      sha256: createHash('sha256').update(kind).digest('hex'),
      licenseStatus: 'owned',
      location: {
        kind: 'archived',
        path: kind === 'image' ? 'assets/missing.png' : 'assets/missing.wav',
      },
    });
  }
  work.tracks
    .find((t) => t.kind === 'audio')
    ?.clips.push(
      clip('other', { kind: 'media', stream: 'audio', assetId: 'audio' }, 120000, 180000),
    );
  work.transitions.push(
    { id: 'fade', kind: 'fade', fromClipId: 'first', toClipId: 'second', durationTicks: 30000 },
    { id: 'push', kind: 'push', fromClipId: 'second', toClipId: 'third', durationTicks: 30000 },
  );
  work.cuts = [
    {
      id: 'clean',
      title: '转场窗外',
      segments: [
        { startTick: 0, endTick: 120000 },
        { startTick: 210000, endTick: 240000 },
      ],
    },
    { id: 'transition', title: '转场', segments: [{ startTick: 180000, endTick: 210000 }] },
  ];
  writeFileSync(join(directory, 'linetest.json'), JSON.stringify(WorkDocumentSchema.parse(work)));
  const ffmpegPath = fakeFfmpeg(root, false);
  const host = new WorkbenchHostController({
    config: new AppConfigStore(join(root, 'config')),
    exportWork: adaptHostExportWork({
      ffmpegPath,
      rasterizer: () => ({ capture: async () => png, dispose() {} }),
    }),
  });
  try {
    await host.dispatch({ type: 'open_work', directory });
    const session = host['current'];
    if (!session) throw Error('未打开作品');
    const call = (input: object) =>
      executeVideoTool(host['ctx'], session, {
        name: 'export_work',
        input,
        signal: new AbortController().signal,
      });
    const run = (kind: string, cutId?: string) =>
      kind === 'video' ? waitForVideo(call, { kind, cutId }) : call({ kind, cutId });
    await expect(run('video', 'clean')).resolves.toMatchObject({ preflight: { ok: true } });
    await expect(run('preflight', 'clean')).resolves.toMatchObject({ ok: true });
    await expect(run('preflight', 'transition')).resolves.toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ targetId: 'scenes/lost.ts' })]),
    });
    await expect(run('video', 'transition')).rejects.toThrow('scenes/lost.ts');
    await expect(run('preflight')).resolves.toMatchObject({ ok: false });
  } finally {
    await host.close();
  }
});

it('导出预检识别旁白播放期间的主画面轨空档并放行连续铺满的作品', async () => {
  const root = temporary();
  const directory = join(root, 'gap-work');
  mkdirSync(directory);
  const work = coreDomain.create('主轨空档检查', '16:9');
  work.tracks[0]?.clips.push(
    clip('act-1', staticScene, 0, 120_000),
    clip('act-2', staticScene, 360_000, 480_000),
  );
  work.tracks
    .find((t) => t.kind === 'voice')
    ?.clips.push(
      clip('vo-1', { kind: 'narration', text: '中间四秒没有画面', words: [] }, 0, 480_000),
    );
  const withGap = await runExportPreflight(WorkDocumentSchema.parse(work), directory);
  expect(withGap.ok).toBe(true);
  expect(withGap.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        severity: 'warning',
        category: 'layout',
        message: expect.stringMatching(/主画面轨在 2\.0s–6\.0s 存在 4\.0 秒空档.*旁白/),
      }),
    ]),
  );

  work.tracks[0]?.clips.push(clip('act-fill', staticScene, 120_000, 360_000));
  const filled = await runExportPreflight(WorkDocumentSchema.parse(work), directory);
  expect(filled.issues.some((i) => i.message.includes('空档'))).toBe(false);
});
