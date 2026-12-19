import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClipSchema, DEFAULT_WORK_VISUAL_THEME, type WorkDocument } from '@linetest/contracts';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { CourseRepository } from '../storage/course-repository.js';
import { coreDomain, type FrameInspectorPort } from '../../../infra/ports.js';
import { pickDefaultCoverFrame, ProjectCoverService } from '../storage/project-cover.js';
import { WorkRepository } from '../storage/work-repository.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';

// 1x1 有效 PNG 与最小有效 JPEG 文件头字节，仅供临时目录单测使用。
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2d8AAAAASUVORK5CYII=',
  'base64',
);
const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xd9,
]);

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), prefix));
  dirs.push(dir);
  return dir;
}

function makeVisualClip(id: string, startTick: number, endTick: number) {
  return ClipSchema.parse({
    id,
    title: '开场标题',
    range: { startTick, endTick },
    takes: [
      {
        id: id + '-t1',
        label: '默认',
        payload: {
          kind: 'primitive_scene',
          objects: [{ kind: 'callout_card', id: 'card-1', title: '测试标题', body: '封面内容' }],
          actions: [],
        },
      },
    ],
    activeTakeId: id + '-t1',
  });
}

function createWorkWithClip(
  directory: string,
  title = '封面测试作品',
  startTick = 0,
): WorkDocument {
  const base = coreDomain.create(title, '16:9');
  const next = coreDomain.apply(base, [
    {
      type: 'add_clip',
      trackId: 'main',
      clip: makeVisualClip('clip-1', startTick, startTick + 120_000),
    },
  ]) as WorkDocument;
  const repo = WorkRepository.create(directory, next);
  repo.close();
  return next;
}

function mockFrames(png = TINY_PNG) {
  const inspect = vi.fn<FrameInspectorPort['inspect']>(async (_work, input) => ({
    frames: input.frameIndices.map((frameIndex) => ({
      frameIndex,
      image: { mimeType: 'image/png', data: png.toString('base64') },
      issues: [],
    })),
  }));
  return { inspect };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('pickDefaultCoverFrame', () => {
  it('空作品或仅有音频轨时返回 null，有画面时优先第 0 帧，否则取首个可见片段起点', () => {
    const empty = coreDomain.create('空作品', '16:9');
    expect(pickDefaultCoverFrame(empty)).toBeNull();

    const fromZero = coreDomain.apply(empty, [
      { type: 'add_clip', trackId: 'main', clip: makeVisualClip('c0', 0, 60_000) },
    ]) as WorkDocument;
    expect(pickDefaultCoverFrame(fromZero)).toBe(0);

    const delayed = coreDomain.apply(empty, [
      { type: 'add_clip', trackId: 'main', clip: makeVisualClip('c1', 60_000, 180_000) },
    ]) as WorkDocument;
    expect(pickDefaultCoverFrame(delayed)).toBe(30);
  });
});

describe('ProjectCoverService', () => {
  it('素材帧尚未就绪时不缓存文字占位，下次能取帧后正常生成缩略图', async () => {
    const workDir = join(tempDir('lt-cover-'), 'work');
    createWorkWithClip(workDir);
    const frames = mockFrames();
    frames.inspect.mockResolvedValueOnce({
      frames: [
        {
          frameIndex: 0,
          image: { mimeType: 'image/png', data: TINY_PNG.toString('base64') },
          issues: [{ kind: 'media_decode_failed', elementIds: ['clip-1'], message: '占位' }],
        },
      ],
    });
    const service = new ProjectCoverService({ frames, signal: new AbortController().signal });
    expect(await service.readCover('work', workDir)).toBeNull();
    expect(await service.readCover('work', workDir)).toMatchObject({ source: 'first_frame' });
    expect(frames.inspect).toHaveBeenCalledTimes(2);
  });

  it('无自定义封面时自动抽取第一帧并命中缓存，清单变化后自动刷新', async () => {
    const workDir = join(tempDir('lt-cover-'), 'work');
    createWorkWithClip(workDir);
    const frames = mockFrames();
    const service = new ProjectCoverService({ frames, signal: new AbortController().signal });

    const first = await service.readCover('work', workDir);
    expect(first?.durationTicks).toBe(120_000);
    expect(first?.source).toBe('first_frame');
    expect(first?.mimeType).toBe('image/png');
    expect(first ? Buffer.from(first.bytes) : undefined).toEqual(TINY_PNG);
    expect(frames.inspect).toHaveBeenCalledTimes(1);

    // 再次读取命中 .linetest 缓存，不重复触发离屏渲染。
    const cached = await service.readCover('work', workDir);
    expect(cached?.durationTicks).toBe(120_000);
    expect(cached?.source).toBe('first_frame');
    expect(frames.inspect).toHaveBeenCalledTimes(1);

    // 修改作品清单后指纹变化，自动重新抽帧。
    const repo = WorkRepository.open(workDir);
    repo.save({
      ...repo.work,
      visualTheme: { ...DEFAULT_WORK_VISUAL_THEME, accent: '#22c55e' },
    });
    repo.close();

    const refreshed = await service.readCover('work', workDir);
    expect(refreshed?.source).toBe('first_frame');
    expect(frames.inspect).toHaveBeenCalledTimes(2);
  });

  it('自定义封面优先于默认首帧，支持更换格式与恢复默认首帧，拒绝伪造图片', async () => {
    const root = tempDir('lt-cover-custom-');
    const workDir = join(root, 'work');
    createWorkWithClip(workDir);
    const pngFile = join(root, 'custom.png');
    const jpgFile = join(root, 'custom.jpg');
    const fakeFile = join(root, 'fake.png');
    writeFileSync(pngFile, TINY_PNG);
    writeFileSync(jpgFile, TINY_JPEG);
    writeFileSync(fakeFile, Buffer.from('not-a-real-image'));

    const frames = mockFrames();
    const service = new ProjectCoverService({ frames, signal: new AbortController().signal });

    expect(() => service.setCustomCoverFromFile('work', workDir, fakeFile)).toThrow('无法识别');

    service.setCustomCoverFromFile('work', workDir, pngFile);
    expect(service.hasCustomCover('work', workDir)).toBe(true);
    expect(existsSync(join(workDir, 'assets/cover.png'))).toBe(true);
    const customPng = await service.readCover('work', workDir);
    expect(customPng?.durationTicks).toBe(120_000);
    expect(customPng?.source).toBe('custom');
    expect(customPng?.mimeType).toBe('image/png');
    expect(frames.inspect).not.toHaveBeenCalled();

    // 更换为 JPEG 时旧 PNG 被清理。
    service.setCustomCoverFromFile('work', workDir, jpgFile);
    expect(existsSync(join(workDir, 'assets/cover.jpg'))).toBe(true);
    expect(existsSync(join(workDir, 'assets/cover.png'))).toBe(false);
    const customJpg = await service.readCover('work', workDir);
    expect(customJpg?.source).toBe('custom');
    expect(customJpg?.mimeType).toBe('image/jpeg');

    // 清除自定义封面后回退到默认第一帧。
    expect(service.clearCustomCover('work', workDir)).toBe(true);
    expect(service.hasCustomCover('work', workDir)).toBe(false);
    const fallback = await service.readCover('work', workDir);
    expect(fallback?.source).toBe('first_frame');
    expect(frames.inspect).toHaveBeenCalledTimes(1);
  });

  it('拒绝读取软链接形式的封面文件', async () => {
    const root = tempDir('lt-cover-symlink-');
    const workDir = join(root, 'work');
    createWorkWithClip(workDir);
    const outside = join(root, 'outside.png');
    writeFileSync(outside, TINY_PNG);
    fixtureLink(outside, join(workDir, 'assets/cover.png'));

    const service = new ProjectCoverService({
      frames: mockFrames(),
      signal: new AbortController().signal,
    });
    expect(service.hasCustomCover('work', workDir)).toBe(false);
    expect(service.readCustomCover('work', workDir)).toBeUndefined();
  });

  it('系列课程无自定义封面时回退首个有效课节封面，设置课程封面后优先生效', async () => {
    const root = tempDir('lt-cover-course-');
    const courseDir = join(root, 'course');
    const repo = CourseRepository.create(courseDir, { title: '系统课' });
    const ep = repo.createEpisode({ title: '第一课', relativeDir: 'ep01' });
    const epWork = WorkRepository.open(join(courseDir, ep.relativeDir));
    epWork.save(
      coreDomain.apply(epWork.work, [
        { type: 'add_clip', trackId: 'main', clip: makeVisualClip('ep-clip', 0, 90_000) },
      ]) as WorkDocument,
    );
    epWork.close();

    const frames = mockFrames();
    const service = new ProjectCoverService({ frames, signal: new AbortController().signal });
    const inherited = await service.readCover('course', courseDir);
    expect(inherited?.durationTicks).toBeUndefined();
    expect(inherited?.source).toBe('first_frame');
    expect(frames.inspect).toHaveBeenCalledTimes(1);

    const jpgFile = join(root, 'course.jpg');
    writeFileSync(jpgFile, TINY_JPEG);
    service.setCustomCoverFromFile('course', courseDir, jpgFile);
    const custom = await service.readCover('course', courseDir);
    expect(custom?.source).toBe('custom');
    expect(custom?.mimeType).toBe('image/jpeg');
  });
});

describe('WorkbenchHostController 封面读写与权限边界', () => {
  it('校验白名单并支持自定义封面、将当前帧设为封面与恢复默认首帧', async () => {
    const root = tempDir('lt-cover-ctrl-');
    const configDir = join(root, 'config');
    const workDir = join(root, 'work');
    const outsideDir = join(root, 'unregistered');
    createWorkWithClip(workDir);
    createWorkWithClip(outsideDir);
    const jpgFile = join(root, 'poster.jpg');
    writeFileSync(jpgFile, TINY_JPEG);

    const frames = mockFrames();
    const host = new WorkbenchHostController({
      config: new AppConfigStore(configDir),
      frames,
      chooseCoverImageFile: async () => jpgFile,
    });
    try {
      await expect(host.readProjectCover('work', outsideDir)).rejects.toThrow('拒绝访问未登记');

      await host.dispatch({ type: 'open_work', directory: workDir });
      expect(host.getSnapshot().currentWorkHasCustomCover).toBe(false);

      // 将当前帧设为封面。
      const revBefore = host.getSnapshot().coverRevision;
      await host.dispatch({ type: 'set_work_cover_frame', frameIndex: 12 });
      expect(frames.inspect).toHaveBeenCalledWith(
        expect.anything(),
        { frameIndices: [12], aspectRatio: '16:9' },
        expect.any(AbortSignal),
        workDir,
      );
      expect(host.getSnapshot().currentWorkHasCustomCover).toBe(true);
      expect(host.getSnapshot().coverRevision).toBe(revBefore + 1);

      const frameCover = await host.readProjectCover('work', workDir);
      expect(frameCover?.source).toBe('custom');
      expect(frameCover?.mimeType).toBe('image/png');

      // 更换为本地图片文件。
      await host.dispatch({ type: 'set_project_cover', kind: 'work', directory: workDir });
      const fileCover = await host.readProjectCover('work', workDir);
      expect(fileCover?.source).toBe('custom');
      expect(fileCover?.mimeType).toBe('image/jpeg');

      // 恢复默认首帧。
      await host.dispatch({ type: 'clear_project_cover', kind: 'work', directory: workDir });
      expect(host.getSnapshot().currentWorkHasCustomCover).toBe(false);
      const autoCover = await host.readProjectCover('work', workDir);
      expect(autoCover?.source).toBe('first_frame');
    } finally {
      await host.close();
    }
  });
});
