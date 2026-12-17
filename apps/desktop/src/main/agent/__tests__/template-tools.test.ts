import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ACTIVE_BUILTIN_HTML_TEMPLATE_IDS,
  BUILTIN_HTML_TEMPLATE_METAS,
  BUILTIN_STYLE_KITS,
  SceneBranches,
  VideoToolSchemas,
  findBuiltinStyleKit,
  type VideoToolName,
} from '@linetest/contracts';
import { expect, it, onTestFinished, vi } from 'vitest';
import * as templateDomain from '../../domains/templates/index.js';
import { SessionLog, WorkEditor, WorkRepository } from '../../domains/work/index.js';
import { JobQueue } from '../../infra/job-queue.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import type { DirectorTemplateServices } from '../video-tools/tool-context.js';
import { videoTool } from '../video-tools/video-tools.js';
import { clip, openWork, primitive } from './director-tools-harness.js';

const styleKitId = 'style_deep_space';
const templateId = 'html_talking_punch_banner';
const catalog: DirectorTemplateServices = {
  search: () => ({ items: [], total: 0 }),
  inspect: () => undefined,
  resolveStyleKit: () => undefined,
};

function fixture(
  work = coreDomain.create('模板工具', '16:9'),
  templates?: DirectorTemplateServices,
) {
  const dir = mkdtempSync(join(tmpdir(), 'lt-template-tools-'));
  const repo = WorkRepository.create(dir, work);
  onTestFinished(() => {
    repo.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const queue = new JobQueue();
  const call = async <Name extends VideoToolName>(name: Name, input: unknown) => {
    const output = await videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name,
      input,
      services: templates ? { templates } : {},
      request: new AbortController().signal,
    });
    return VideoToolSchemas[name].output.parse(output) as ReturnType<
      (typeof VideoToolSchemas)[Name]['output']['parse']
    >;
  };
  return { call, repo, editor, dir };
}

it('经工作台工具套接字检索并应用风格，接受前保持原作，技能速查覆盖目录', async () => {
  const { call, review, work } = await openWork();
  const before = work();
  const { items } = await call('search_templates', { kind: 'style_kit', query: '深空流光' });
  const match = items.find((item) => item.id === styleKitId);
  assert(match);
  const kit = await call('inspect_template', { kind: match.kind, id: match.id });
  assert('visualTheme' in kit);
  const { card } = await call('apply_style_kit', { styleKitId: kit.id });
  expect(card.status).toBe('pending');
  expect(work()).toEqual(before);
  await review(card.cardId, 'accept');
  expect(await call('get_work_outline', {})).toMatchObject({
    templateContext: { styleKitId },
    visualTheme: kit.visualTheme,
  });
  const { markdown } = await call('read_skill', { name: 'packaging', file: 'templates.md' });
  for (const id of [...BUILTIN_STYLE_KITS.map((k) => k.id), ...ACTIVE_BUILTIN_HTML_TEMPLATE_IDS]) {
    expect(markdown).toContain(id);
  }
});

it('区分粗剪套件和风格包，技能批读按顺序去重且沿用文件白名单', async () => {
  const { call } = fixture();
  await expect(
    call('inspect_template', { kind: 'component', id: 'editorial_paper_essay' }),
  ).rejects.toThrow(/style_kit.*styleKitId/u);
  await expect(call('inspect_template', { kind: 'component', id: styleKitId })).rejects.toThrow(
    /style_kit.*styleKitId/u,
  );
  const guide = { name: 'voice-audio' };
  const file = { name: 'voice-audio', file: 'audio.md' };
  const { markdown } = await call('read_skill', { items: [guide, file, guide] });
  const body = (await call('read_skill', guide)).markdown;
  expect(markdown.split(body)).toHaveLength(2);
  expect(markdown.indexOf(body)).toBeLessThan(
    markdown.indexOf((await call('read_skill', file)).markdown),
  );
  await expect(
    call('read_skill', { items: [guide, { ...file, file: '../audio.md' }] }),
  ).rejects.toThrow();
  await expect(call('read_skill', { ...guide, items: [file] })).rejects.toThrow();
  await expect(call('inspect_clip', { clipId: 'placeholder-nope' })).rejects.toThrow(
    /get_work_outline/u,
  );
});

it('未装配目录时只检索六个真实风格包，按题材、来源和关键词过滤后再截断', async () => {
  const { call } = fixture();
  const defaults = await call('search_templates', {});
  expect(defaults.items).toHaveLength(5);
  expect(defaults.total).toBe(6);
  expect(defaults.items.every((item) => item.source === 'builtin' && !item.userPriority)).toBe(
    true,
  );
  expect(await call('search_templates', { genre: 'explainer', limit: 1 })).toMatchObject({
    total: 2,
    items: [{ id: styleKitId }],
  });
  expect(
    await call('search_templates', {
      kind: 'style_kit',
      query: ' 科技 ',
      source: 'builtin',
      aspectRatio: '9:16',
    }),
  ).toMatchObject({ total: 1, items: [{ id: styleKitId }] });
  for (const input of [{ source: 'user' }, { kind: 'component' }, { kind: 'blueprint' }]) {
    expect(await call('search_templates', input)).toEqual({ items: [], total: 0 });
  }
  expect(await call('inspect_template', { kind: 'style_kit', id: styleKitId })).toEqual(
    findBuiltinStyleKit(styleKitId),
  );
  await expect(call('inspect_template', { kind: 'component', id: styleKitId })).rejects.toThrow(
    '找不到指定模板：' + styleKitId,
  );
  await expect(call('apply_style_kit', { styleKitId: 'missing' })).rejects.toThrow(
    '找不到指定风格包：missing',
  );
});

it('传递目录筛选条件，个人模板优先且不改变匹配总数，按层级查看完整元数据', async () => {
  const component = BUILTIN_HTML_TEMPLATE_METAS.find((item) => item.id === templateId);
  assert(component);
  const user = { ...component, id: 'personal_banner', source: 'user' as const };
  const search = vi.fn<DirectorTemplateServices['search']>(() => ({
    items: [component, user].map(({ id, source, name, tagline }) => ({
      id,
      source,
      name,
      tagline,
      kind: 'component',
      userPriority: source === 'user',
    })),
    total: 2,
  }));
  const { call } = fixture(undefined, {
    ...catalog,
    search,
    inspect: ({ kind, id }) => (kind === 'component' && id === user.id ? user : undefined),
  });
  const input = { genre: 'talking_head', kind: 'component', aspectRatio: '16:9', limit: 1 };
  expect(await call('search_templates', input)).toMatchObject({
    total: 2,
    items: [{ id: user.id, userPriority: true }],
  });
  expect(search).toHaveBeenCalledWith(input);
  expect(await call('inspect_template', { kind: 'component', id: user.id })).toEqual(user);
  await expect(call('inspect_template', { kind: 'style_kit', id: styleKitId })).rejects.toThrow(
    '找不到指定模板：' + styleKitId,
  );
});

function timeline() {
  const work = coreDomain.create('片头', '16:9');
  const main = work.tracks.find((track) => track.kind === 'main');
  assert(main);
  main.clips.push(clip('a', primitive, 0, 120_000), clip('b', primitive, 120_000, 240_000));
  work.transitions.push({
    id: 'ab',
    fromClipId: 'a',
    toClipId: 'b',
    kind: 'slide',
    durationTicks: 12_000,
  });
  work.templateContext = { blueprintId: 'demo_recipe', styleKitId: 'style_warm_film' };
  return work;
}

it('换肤仅生成一条领域命令，接受后大纲保留配方并更新主题、闪避与已有转场', async () => {
  const kit = findBuiltinStyleKit(styleKitId);
  assert(kit);
  const work = timeline();
  const { call, editor, repo } = fixture(work, catalog);
  expect((await call('get_work_outline', {})).templateContext).toEqual(work.templateContext);
  const { card } = await call('apply_style_kit', { styleKitId, applyTransitions: true });
  const { duckingEnabled, duckingGainDb } = kit.audioPackage;
  const audioMix = { duckingEnabled, duckingGainDb };
  expect(card.status).toBe('pending');
  expect(card.commands).toEqual([
    {
      type: 'apply_style_kit',
      styleKitId,
      styleKitName: kit.name,
      visualTheme: kit.visualTheme,
      audioMix,
      preferredTransition: kit.preferredTransition,
      ...(kit.transitionPalette ? { transitionPalette: kit.transitionPalette } : {}),
    },
  ]);
  expect(repo.work).toEqual(work);
  editor.review(card.cardId, 'accept');
  const expected = {
    visualTheme: kit.visualTheme,
    templateContext: { blueprintId: 'demo_recipe', styleKitId },
    audioMix,
  };
  expect(repo.work).toMatchObject({
    ...expected,
    transitions: [
      {
        id: 'ab',
        kind: kit.preferredTransition.type,
        durationTicks: kit.preferredTransition.durationTicks,
      },
    ],
  });
  expect(await call('get_work_outline', {})).toMatchObject(expected);
});

it('目录风格优先，传 plan 由宿主编排方案步骤，关闭闪避联动且默认不动转场', async () => {
  const kit = findBuiltinStyleKit(styleKitId);
  assert(kit);
  const user = { ...kit, name: '个人配色', source: 'user' as const };
  const { call } = fixture(undefined, { ...catalog, resolveStyleKit: () => user });
  const input = { plan: '整片配色', styleKitId, applyAudioMix: false };
  const { card } = await call('apply_style_kit', input);
  expect(card.plan).toMatchObject({ title: input.plan, index: 1 });
  expect(card.commands).toEqual([
    {
      type: 'apply_style_kit',
      styleKitId,
      styleKitName: user.name,
      visualTheme: user.visualTheme,
    },
  ]);
  const revised = await call('apply_style_kit', {
    ...input,
    supersedesCardId: card.cardId,
    summary: '调整个人配色',
  });
  expect(revised.card).toMatchObject({
    plan: card.plan,
    supersedesCardId: card.cardId,
    summary: '调整个人配色',
  });
});

it.each(['画面', '字幕', '转场', '音轨'])(
  '%s定稿冲突返回 blocked_by_lock，整卡不生效',
  async (target) => {
    const work = timeline();
    const kit = findBuiltinStyleKit(styleKitId);
    assert(kit);
    if (target === '转场' || target === '音轨') work.visualTheme = kit.visualTheme;
    if (target === '音轨') work.audioMix = { duckingEnabled: false, duckingGainDb: -6 };
    const trackKind = target === '字幕' ? 'cue' : target === '音轨' ? 'audio' : 'main';
    const track = work.tracks.find((item) => item.kind === trackKind);
    assert(track);
    if (trackKind !== 'main') {
      track.clips.push(clip('locked', { kind: 'narration', text: '定稿', words: [] }, 0, 60_000));
    }
    const locked = track.clips[0];
    assert(locked);
    locked.locks.locked = true;
    const { call, repo } = fixture(work);
    const { card } = await call('apply_style_kit', {
      styleKitId,
      applyTransitions: target === '转场',
      applyAudioMix: target === '音轨',
    });
    expect(card.status).toBe('blocked_by_lock');
    expect(repo.work).toEqual(work);
  },
);

const source = `export function renderFrame({props}) {
  if (typeof props.title !== 'string') throw Error('标题必须为文字');
  return { html: '<b>' + props.title + '</b>', opaqueBackdrop: false };
}`;
const scene = { kind: 'template', templateId, summary: '插入口播条', props: { title: '开场' } };

function componentCatalog(code = source, opaqueBackdrop = false): DirectorTemplateServices {
  return {
    ...catalog,
    materializeComponent: ({ props }) => ({
      runtime: 'html',
      source: code,
      props: { size: 24, ...props },
      durationTicks: 90_000,
      opaqueBackdrop,
    }),
  };
}

/** 仅替代尚未装配新目录的旧源码比对器，仍逐次核对实际暂存内容，制卡与审阅走真实编辑器。 */
function stubCatalogSourceCheck() {
  const check = vi
    .spyOn(templateDomain, 'assertTemplateSources')
    .mockImplementation((dir, _, proposal) => {
      expect(proposal.stagingScenePaths).toHaveLength(1);
      for (const path of proposal.stagingScenePaths)
        expect(readFileSync(join(dir, path), 'utf8')).toBe(source);
    });
  onTestFinished(() => {
    check.mockRestore();
  });
  return check;
}

it('透明 HTML 画件试跑时解析变量，暂存及接受后保留模板、默认参数和变量绑定', async () => {
  const check = stubCatalogSourceCheck();
  const work = coreDomain.create('演示', '16:9');
  work.variables = [{ id: 'title', label: '标题', value: '开场' }];
  const services = componentCatalog();
  const materialize = vi.spyOn(services, 'materializeComponent');
  const { call, editor, repo, dir } = fixture(work, services);
  const props = { title: { $var: 'title' } };
  const result = SceneBranches.template.output.parse(
    await call('propose_scene', { ...scene, startTick: 60_000, props }),
  );
  expect(materialize).toHaveBeenCalledWith({
    templateId,
    props,
    variables: work.variables,
    clipTitle: scene.summary,
  });
  const { card, stagingPath } = result;
  expect(stagingPath).toMatch(/^scenes\/\.staging\//);
  expect(readFileSync(join(dir, stagingPath), 'utf8')).toBe(source);
  const payload = {
    kind: 'custom_scene',
    templateId,
    runtime: 'html',
    props: { ...props, size: 24 },
  };
  expect(card).toMatchObject({
    status: 'pending',
    stagingScenePaths: [stagingPath],
    commands: [
      {
        type: 'add_clip',
        trackId: 'overlay',
        clip: {
          range: { startTick: 60_000, endTick: 150_000 },
          takes: [{ payload: { ...payload, path: stagingPath } }],
        },
      },
    ],
  });
  editor.review(card.cardId, 'accept');
  expect(check.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(
    repo.work.tracks.find((t) => t.kind === 'overlay')?.clips[0]?.takes[0]?.payload,
  ).toMatchObject(payload);
});

it('个人画件按背景选轨，允许显式目标和原位替换，缺叠加轨时同卡创建', async () => {
  stubCatalogSourceCheck();
  const input = { ...scene, templateId: 'personal_title' };
  const { call } = fixture(undefined, componentCatalog(source, true));
  const insert = { ...input, startTick: 0, durationTicks: 60_000 };
  const proposed = await call('propose_scene', insert);
  expect(proposed).toMatchObject({
    card: {
      commands: [
        {
          type: 'add_clip',
          trackId: 'main',
          clip: {
            range: { startTick: 0, endTick: 60_000 },
          },
        },
      ],
    },
  });
  expect(await call('propose_scene', { ...insert, trackId: 'overlay' })).toMatchObject({
    card: { commands: [{ type: 'add_clip', trackId: 'overlay' }] },
  });
  const work = timeline();
  work.tracks = work.tracks.filter((track) => track.kind !== 'overlay');
  const transparent = fixture(work, componentCatalog());
  expect(await transparent.call('propose_scene', { ...input, clipId: 'a' })).toMatchObject({
    card: {
      commands: [
        { type: 'add_take', clipId: 'a', take: { payload: { templateId: input.templateId } } },
        { type: 'switch_take', clipId: 'a' },
      ],
    },
  });
  expect(await transparent.call('propose_scene', insert)).toMatchObject({
    card: { commands: [{ type: 'add_track', track: { kind: 'overlay' } }, { type: 'add_clip' }] },
  });
});

it('目录缺失、源码语法错误、沙箱拒绝或 HTML 试跑失败都不残留暂存文件和修改卡', async () => {
  const input = { ...scene, startTick: 0 };
  await expect(fixture().call('propose_scene', input)).rejects.toThrow('尚未接入该画件模板');
  for (const [code, error] of [
    ['export function renderFrame(', /Expected|Unexpected|Syntax/i],
    ['export function renderFrame() { return { html: String(Date.now()) }; }', /禁止读取挂钟/],
    ['export function renderFrame() { throw Error("试跑失败") }', /帧试跑失败/],
  ] as const) {
    const { call, repo, dir } = fixture(undefined, componentCatalog(code));
    await expect(call('propose_scene', input)).rejects.toThrow(error);
    expect(repo.index.pendingCards()).toEqual([]);
    expect(readdirSync(join(dir, 'scenes/.staging'))).toEqual([]);
  }
});

it('inspect_template 省略 kind 时自动按画件/风格/配方识别，apply_style_kit 透传配方与保留转场开关', async () => {
  const { call } = fixture();
  expect(await call('inspect_template', { id: styleKitId })).toEqual(
    findBuiltinStyleKit(styleKitId),
  );
  const styled = await call('apply_style_kit', {
    styleKitId,
    blueprintId: 'bp_explainer_keynote',
    applyTransitions: true,
    preserveTransitionKinds: true,
  });
  expect(styled.card.commands[0]).toMatchObject({
    type: 'apply_style_kit',
    styleKitId,
    blueprintId: 'bp_explainer_keynote',
    preserveTransitionKinds: true,
  });
});
