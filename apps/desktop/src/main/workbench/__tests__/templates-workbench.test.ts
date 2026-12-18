import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findBuiltinStyleKit, VideoToolSchemas, WorkDocumentSchema } from '@linetest/contracts';
import { tickToFrameFloor } from '@linetest/core';
import { expect, it, vi } from 'vitest';
import {
  acceptCardRequest,
  applyFixture,
  callDirector,
  currentWork,
  withMediaWork,
} from '../../__tests__/fixtures/media-fixtures.js';
import { createBuiltinTemplateProvider } from '../../domains/templates/index.js';
import type { DirectorFrameInspector } from '../../agent/video-tools/tool-context.js';

const headline = 'html_kinetic_headline';
const editorial = 'html_talking_editorial_card';
const neon = 'style_neon_pulse';
const swiss = 'style_swiss_minimal';
const insert = { type: 'insert_component_template', templateId: headline };
const changeStyle = { type: 'apply_style_kit', styleKitId: swiss };
const refresh = { type: 'refresh_template_catalog' };
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function pause() {
  let resume = () => {};
  const promise = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return { promise, resume };
}

it('启动自动发布完整目录，个人目录刷新只公开元数据', async () => {
  await withMediaWork(async (host, _, root) => {
    await vi.waitFor(() => expect(host.getSnapshot().templates.components).toHaveLength(44));
    const { templates } = host.getSnapshot();
    expect(templates.styleKits).toHaveLength(6);
    const dir = join(root, 'config', 'templates', 'styles');
    mkdirSync(dir, { recursive: true });
    const id = 'personal_swiss';
    writeFileSync(join(dir, id + '.json'), JSON.stringify({ ...findBuiltinStyleKit(swiss), id }));
    await host.dispatch(refresh);
    const updated = host.getSnapshot().templates;
    expect(updated.styleKits[0]).toMatchObject({ id, source: 'user' });
    expect(JSON.stringify(updated)).not.toContain(root);
    expect(updated).not.toHaveProperty('userTemplatesDirectory');
  });
});

it('启动扫描尚未完成时，导演首轮检索和风格建项等待同一次扫描', async () => {
  const provider = createBuiltinTemplateProvider();
  const gate = pause();
  const listTemplates = vi.fn(async () => {
    await gate.promise;
    return provider.listTemplates();
  });
  await withMediaWork(
    async (host, _, root) => {
      await vi.waitFor(() => expect(listTemplates).toHaveBeenCalledOnce());
      expect(host.getSnapshot().templates.components).toHaveLength(0);
      const lookup = vi.spyOn(host['ctx'].templates, 'search');
      const search = callDirector(host, 'inspect_work', { templateKind: 'component' });
      const create = host.dispatch({
        type: 'create_work',
        directory: join(root, 'second'),
        title: '风格',
        styleKitId: neon,
      });
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(lookup).not.toHaveBeenCalled();
      } finally {
        gate.resume();
      }
      await expect(search).resolves.toMatchObject({ templates: { total: 33 } });
      expect(lookup).toHaveBeenCalledOnce();
      await create;
      expect(currentWork(host).templateContext).toEqual({ styleKitId: neon });
      expect(listTemplates).toHaveBeenCalledTimes(1);
    },
    { templateProviders: [{ ...provider, listTemplates }] },
  );
});

it('创建时首份清单和导演首轮大纲都带所选风格，画幅独立设置', async () => {
  await withMediaWork(async (host, _, root) => {
    const directory = join(root, 'kinetic');
    const create = {
      type: 'create_work',
      directory,
      title: '节奏',
      styleKitId: neon,
      aspectRatio: '9:16',
    };
    await host.dispatch(create);
    const disk = WorkDocumentSchema.parse(
      JSON.parse(readFileSync(join(directory, 'linetest.json'), 'utf8')),
    );
    const kit = findBuiltinStyleKit(neon);
    assert(kit);
    const { duckingGainDb, duckingEnabled } = kit.audioPackage;
    const templateContext = { styleKitId: neon };
    expect(disk).toMatchObject({
      templateContext,
      visualTheme: kit.visualTheme,
      audioMix: { duckingGainDb, duckingEnabled },
      aspectRatio: '9:16',
    });
    expect(host.getSnapshot().undoCount).toBe(0);
    await expect(callDirector(host, 'inspect_work', {})).resolves.toMatchObject({
      outline: { templateContext },
    });
    await host.dispatch({
      ...create,
      directory: join(root, 'override'),
      aspectRatio: '9:16',
      styleKitId: swiss,
    });
    expect(currentWork(host)).toMatchObject({
      aspectRatio: '9:16',
      templateContext: { styleKitId: swiss },
      visualTheme: findBuiltinStyleKit(swiss)?.visualTheme,
    });
    await host.dispatch({
      type: 'create_work',
      directory: join(root, 'kit'),
      title: '纯风格',
      styleKitId: neon,
    });
    expect(currentWork(host).templateContext).toEqual({ styleKitId: neon });
    await host.dispatch({
      type: 'create_work',
      title: '无模板',
      directory: join(root, 'blank'),
    });
    expect(currentWork(host).templateContext).toBeUndefined();
    expect(currentWork(host).aspectRatio).toBe('16:9');
  });
});

it('无效风格在创建目录前失败，原作品保持打开', async () => {
  await withMediaWork(async (host, _, root) => {
    const before = currentWork(host);
    const directory = join(root, 'invalid');
    const create = { type: 'create_work', directory, title: '错误风格' };
    await expect(host.dispatch({ ...create, styleKitId: 'missing' })).rejects.toThrow(
      '找不到指定风格包：missing',
    );
    expect(existsSync(directory)).toBe(false);
    const ctx = host['ctx'];
    ctx.writeConfig({ ...ctx.preferences, projectsDirectory: directory });
    await expect(
      host.dispatch({
        type: 'create_work',
        title: '错误风格',
        useDefaultLibrary: true,
        styleKitId: 'missing',
      }),
    ).rejects.toThrow('找不到指定风格包');
    expect(existsSync(directory)).toBe(false);
    expect(currentWork(host)).toEqual(before);
  });
});

it('直接换肤可保留闪避，整片定稿冲突不写清单或撤销记录', async () => {
  await withMediaWork(async (host, directory) => {
    await host.dispatch(insert);
    await host.dispatch({ ...changeStyle, styleKitId: neon });
    const styled = currentWork(host);
    expect(styled.templateContext?.styleKitId).toBe(neon);
    expect(styled.audioMix?.duckingGainDb).toBe(-9);
    await host.dispatch({ ...changeStyle, applyAudioMix: false });
    const work = currentWork(host);
    expect(work.visualTheme).toEqual(findBuiltinStyleKit(swiss)?.visualTheme);
    expect(work.audioMix).toEqual(styled.audioMix);
    expect(work.templateContext?.styleKitId).toBe(swiss);
    const clipId = work.tracks.find((t) => t.kind === 'main')?.clips[0]?.id;
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId } });
    const manifest = join(directory, 'linetest.json');
    const before = readFileSync(manifest, 'utf8');
    const { undoCount } = host.getSnapshot();
    await expect(
      host.dispatch({ ...changeStyle, styleKitId: neon, applyTransitions: true }),
    ).rejects.toThrow('定稿锁');
    expect(readFileSync(manifest, 'utf8')).toEqual(before);
    expect(host.getSnapshot().undoCount).toBe(undoCount);
  });
});

it('仅显式选择时替换转场，同一主题下仍检查转场两端的定稿锁', async () => {
  await withMediaWork(async (host) => {
    await host.dispatch(insert);
    await host.dispatch(insert);
    const clips = currentWork(host).tracks.find((track) => track.kind === 'main')?.clips;
    const fromClipId = clips?.[0]?.id;
    const toClipId = clips?.[1]?.id;
    const transition = { id: 'edge', fromClipId, toClipId, kind: 'fade', durationTicks: 6000 };
    applyFixture(host, { type: 'add_transition', transition });
    await host.dispatch(changeStyle);
    expect(currentWork(host).transitions[0]).toMatchObject(transition);
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: toClipId } });
    await expect(host.dispatch({ ...changeStyle, applyTransitions: true })).rejects.toThrow(
      '定稿锁',
    );
    expect(currentWork(host).transitions[0]).toMatchObject(transition);
    await host.dispatch({ type: 'command', command: { type: 'unlock_clip', clipId: toClipId } });
    await host.dispatch({ ...changeStyle, applyTransitions: true });
    expect(currentWork(host).transitions[0]).toMatchObject({
      kind: 'whip_pan',
      durationTicks: 24000,
    });
  });
});

it('主轨、缺失的叠加轨和旧模板都插入可编译源码，连续插入顺延，错误不留文件', async () => {
  await withMediaWork(async (host, directory) => {
    applyFixture(host, { type: 'remove_track', trackId: 'overlay' });
    const props = { lines: ['试一试', '新标题'] };
    await host.dispatch({ ...insert, props });
    await host.dispatch({ ...insert, templateId: editorial });
    await host.dispatch({ ...insert, templateId: 'canvas_chapter_title', trackId: 'main' });
    const { tracks } = currentWork(host);
    const main = tracks.find((t) => t.kind === 'main');
    const overlay = tracks.find((t) => t.kind === 'overlay');
    expect(main?.clips).toHaveLength(2);
    expect(main?.clips[0]?.takes[0]?.payload).toMatchObject({ templateId: headline, props });
    expect(main?.clips[1]?.range.startTick).toEqual(main?.clips[0]?.range.endTick);
    expect(main?.clips[1]?.takes[0]?.payload).toMatchObject({ templateId: 'canvas_chapter_title' });
    expect(overlay?.clips[0]?.takes[0]?.payload).toMatchObject({ templateId: editorial });
    for (const clip of tracks.flatMap((t) => t.clips)) {
      const payload = clip.takes[0]?.payload;
      assert(payload?.kind === 'custom_scene');
      expect(payload.path).toMatch(/^scenes\/[^/]+\.ts$/);
      const source = readFileSync(join(directory, payload.path), 'utf8');
      expect(await host.readCustomSceneSource(payload.path)).toEqual(source);
      expect(await host.readCustomScene(payload.path)).toContain('renderFrame');
    }
    const files = readdirSync(join(directory, 'scenes'));
    await expect(host.dispatch({ ...insert, trackId: 'missing' })).rejects.toThrow(
      '找不到目标轨道',
    );
    await expect(host.dispatch({ ...insert, props: { lines: [] } })).rejects.toThrow('lines');
    expect(readdirSync(join(directory, 'scenes'))).toEqual(files);
  });
});

it('插入时清单提交失败，回收新源码并保留原画件', async () => {
  await withMediaWork(async (host, directory) => {
    await host.dispatch(insert);
    const before = currentWork(host);
    const files = readdirSync(join(directory, 'scenes'));
    const repo = host['current']?.editor.repo;
    assert(repo);
    vi.spyOn(repo, 'save').mockImplementationOnce(() => {
      expect(readdirSync(join(directory, 'scenes'))).toHaveLength(files.length + 1);
      throw new Error('清单提交失败');
    });
    await expect(host.dispatch(insert)).rejects.toThrow('清单提交失败');
    expect(readdirSync(join(directory, 'scenes'))).toEqual(files);
    expect(currentWork(host)).toEqual(before);
  });
});

it('导演检索、查看、制卡、试看、接受 HTML 源码并换肤，试看期间拒绝创作者写入', async () => {
  await withMediaWork(async (host, directory) => {
    const search = await callDirector(host, 'inspect_work', {
      templateKind: 'component',
      templateQuery: headline,
    });
    expect(search).toMatchObject({ templates: { items: [{ id: headline }], total: 1 } });
    const info = await callDirector(host, 'inspect_work', {
      templateKind: 'component',
      templateId: headline,
    });
    expect(info).toMatchObject({ template: { runtime: 'html', opaqueBackdrop: true } });
    const { card, stagingPath } = VideoToolSchemas.write_scene.output.parse(
      await callDirector(host, 'write_scene', {
        templateId: headline,
        track: 'main',
        title: '开场',
        atSec: 0,
        durationSec: 3,
        summary: '大字开场',
      }),
    );
    expect(card.status).toBe('pending');
    const source = readFileSync(join(directory, stagingPath), 'utf8');
    await host.dispatch({ type: 'review_card', action: 'preview', cardId: card.cardId });
    await expect(host.dispatch(changeStyle)).rejects.toThrow('退出试看');
    await expect(host.dispatch(insert)).rejects.toThrow('退出试看');
    await host.dispatch(acceptCardRequest(host, card.cardId));
    const payload = currentWork(host).tracks.find((t) => t.kind === 'main')?.clips[0]?.takes[0]
      ?.payload;
    assert(payload?.kind === 'custom_scene');
    expect(payload.templateId).toBe(headline);
    expect(await host.readCustomSceneSource(payload.path)).toBe(source);
    expect(existsSync(join(directory, stagingPath))).toBe(false);
    const style = await callDirector(host, 'edit_timeline', {
      ops: [{ op: 'set_style', styleKitId: swiss }],
    });
    assert('card' in style);
    expect(style.card.status).toBe('pending');
    expect(currentWork(host).templateContext).toBeUndefined();
    await host.dispatch(acceptCardRequest(host, style.card.cardId));
    expect(currentWork(host).templateContext?.styleKitId).toBe(swiss);
  });
});

it('目录刷新不等首帧，预热完成后广播 PNG，下一次复用缓存', async () => {
  const gate = pause();
  const renderTemplateThumbnail = vi.fn(async () => {
    await gate.promise;
    return png;
  });
  await withMediaWork(
    async (host) => {
      const onRefresh = vi.fn();
      host.subscribe((s) =>
        onRefresh(s.templates.components.find((c) => c.id === headline)?.thumbnailDataUrl),
      );
      await host.dispatch(refresh);
      expect(renderTemplateThumbnail).toHaveBeenCalledOnce();
      expect(
        host.getSnapshot().templates.components.find((c) => c.id === headline)?.thumbnailDataUrl,
      ).toBeUndefined();
      gate.resume();
      const url = 'data:image/png;base64,' + png.toString('base64');
      // 33 张首帧逐张让出事件循环，除约 528 毫秒等待外还要为渲染、落盘和刷新留出时间。
      await vi.waitFor(() => expect(onRefresh).toHaveBeenCalledWith(url), { timeout: 3000 });
      const catalog = host.getSnapshot().templates;
      expect(catalog.components.find((c) => c.id === headline)?.thumbnailDataUrl).toBe(url);
      await host.dispatch(refresh);
      expect(renderTemplateThumbnail).toHaveBeenCalledTimes(33);
    },
    { renderTemplateThumbnail },
  );
});

it('默认抽帧使用画件的中点，失败单项不阻断后续渲染', async () => {
  const inspect = vi
    .fn<DirectorFrameInspector['inspect']>()
    .mockRejectedValueOnce(new Error('离屏失败'))
    .mockImplementation(async (_, input) => ({
      frames: [
        {
          frameIndex: input.frameIndices[0] ?? 0,
          issues: [],
          image: { mimeType: 'image/png', data: png.toString('base64') },
        },
      ],
    }));
  await withMediaWork(
    async (host) => {
      await host.dispatch(refresh);
      const active = () =>
        host.getSnapshot().templates.components.filter((c) => c.catalogTier !== 'legacy');
      await vi.waitFor(() => expect(active()[1]?.thumbnailDataUrl).toBeDefined(), {
        timeout: 3000,
      });
      const first = inspect.mock.calls[0];
      assert(first);
      const [work, input, , directory, sources] = first;
      const component = active()[0];
      assert(component);
      expect(input.frameIndices).toEqual([
        tickToFrameFloor(Math.floor(component.defaultDurationTicks / 2), work.fps),
      ]);
      const payload = work.tracks.flatMap((t) => t.clips)[0]?.takes[0]?.payload;
      assert(payload?.kind === 'custom_scene');
      expect(payload.templateId).toBe(component.id);
      expect(directory).toBeUndefined();
      expect(sources?.get(payload.path)).toContain('renderFrame');
      expect(active()[0]?.thumbnailDataUrl).toBeUndefined();
      expect(currentWork(host).tracks.flatMap((t) => t.clips)).toEqual([]);
    },
    { frames: { inspect } },
  );
});
