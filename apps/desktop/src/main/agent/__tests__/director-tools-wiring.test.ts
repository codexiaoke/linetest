import assert from 'node:assert/strict';
import { fixtureLink } from '../../domains/__tests__/fixture-link.js';
import { linkSync, mkdirSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { WorkCommand } from '@linetest/contracts';
import { buildCompactMcpToolResult } from '../../../acp-bridge/compact-tools.js';
import {
  add,
  clip,
  importScreenshot,
  narration,
  openWork,
  png,
  speechProfile,
  tokenSecrets,
} from './director-tools-harness.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

it('工具桥隐藏错误中的磁盘路径和出处中的跨平台绝对路径，保留相对路径', async () => {
  const f = await openWork();
  const example = clip('paths', { kind: 'primitive_scene', objects: [], actions: [] }, 0, 60000);
  for (const [index, file] of [
    'src/example.ts',
    'C:\\Users\\private-user\\demo.ts',
    '/home/private-user/My Files/a.ts',
  ].entries()) {
    example.provenance.push({
      id: 'p' + index,
      licenseStatus: 'unconfirmed',
      licenseNote: '授权文件：/Users/private-user/My Files/授权.pdf',
      source: { kind: 'code', file, startLine: 1, endLine: 2 },
    });
  }
  await f.command(add('main', example));
  for (const query of [{ clipId: 'paths' }, { clipId: 'paths', includeProvenance: true }]) {
    const response = JSON.stringify(await f.call('inspect_work', query));
    expect(response).not.toContain('private-user');
    for (const path of ['src/example.ts', 'demo.ts', 'a.ts']) expect(response).toContain(path);
  }
  for (const path of [
    '/Users/private-user/My Files/image.png',
    'C:\\Users\\private-user\\image.png',
    '\\\\server\\share\\private-user\\a.png',
  ]) {
    vi.spyOn(f.inspector, 'inspect').mockRejectedValueOnce(
      new Error("ENOENT: open '" + path + "'"),
    );
    await expect(
      f.call('preview_canvas', { atSec: [0 / 30], aspectRatio: '16:9' }),
    ).rejects.toThrow(/^工具调用失败，请检查本地文件和服务配置$/);
  }
});

it('纯文本 ACP 只收到图片的尺寸、文件名、状态和建议，不携带图片字节', async () => {
  const f = await openWork('approval_required', {}, false);
  const asset = await importScreenshot(f);
  const data = Buffer.from('synthetic-jpeg').toString('base64');
  vi.spyOn(f.inspector, 'inspectImage').mockResolvedValue({ width: 123, height: 456, data });
  const result = await f.media({ assetId: asset.id });
  const compact = buildCompactMcpToolResult(result);
  expect(compact.structuredContent).toMatchObject({
    path: '截图.png',
    imageSize: { width: 123, height: 456 },
    analysis: { status: expect.stringMatching(/^(queued|running|done)$/) },
    message: expect.stringMatching(/看不了图片.*设置 → AI 导演.*用文字描述界面/),
  });
  expect(compact.content.map((item) => item.type)).toEqual(['text']);
  expect(JSON.stringify(compact)).not.toContain(data);
});

it('查看未入轨的图片忽略视频时间，只在 MCP 图片块返回 JPEG，原件改变后拒绝读取', async () => {
  const f = await openWork();
  const asset = await importScreenshot(f);
  const data = Buffer.from('synthetic-jpeg').toString('base64');
  const encode = vi
    .spyOn(f.inspector, 'inspectImage')
    .mockResolvedValue({ width: 1, height: 1, data });
  for (const input of [{}, { framesAtSec: [123], retryAnalysis: true }]) {
    const result = await f.media({ assetId: asset.id, ...input });
    expect(['queued', 'running', 'done']).toContain(result.analysis.status);
    expect(result).toMatchObject({ path: '截图.png', external: true });
    expect(result.sourceFrames).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(asset.location.path);
    const compact = buildCompactMcpToolResult(result);
    expect(compact.structuredContent).toMatchObject({
      image: true,
      imageSize: { width: 1, height: 1 },
    });
    expect(JSON.stringify(compact.structuredContent)).not.toContain(data);
    expect(compact.content).toEqual([
      { type: 'image', mimeType: 'image/jpeg', data },
      { type: 'text', text: JSON.stringify(compact.structuredContent) },
    ]);
  }
  expect(encode).toHaveBeenCalledWith(png, expect.any(AbortSignal));
  writeFileSync(asset.location.path, '已替换');
  await expect(f.media({ assetId: asset.id })).rejects.toThrow(
    /^无法读取图片，请检查原件是否损坏或已更换$/,
  );
  expect(encode).toHaveBeenCalledTimes(2);
});

it('断线时中止进行中的图片缩放任务', async () => {
  const f = await openWork();
  const asset = await importScreenshot(f);
  const encode = vi
    .spyOn(f.inspector, 'inspectImage')
    .mockImplementation(
      (_bytes, signal) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
    );
  const response = f.media({ assetId: asset.id }).catch(() => undefined);
  await vi.waitFor(() => expect(encode).toHaveBeenCalledOnce());
  f.disconnect();
  await vi.waitFor(() => expect(encode.mock.calls[0]?.[1].aborted).toBe(true));
  await response;
});

it.each(['待审', '接受后'])('%s的外部登记图片在抽帧和分镜中均显示原图', async (state) => {
  const f = await openWork();
  const asset = await importScreenshot(f);
  const { card } = await f.edit({
    summary: '查看参考图',
    commands: [add('main', clip('reference', { kind: 'media', assetId: asset.id }, 0, 60_000))],
  });
  if (state === '接受后') await f.review(card.cardId, 'accept');
  const target = state === '待审' ? { cardId: card.cardId } : {};
  for (const args of [{ atSec: [28 / 30] }, { sampleCount: 2 }]) {
    f.capture.mockClear();
    const result = await f.call('preview_canvas', { ...args, ...target, aspectRatio: '16:9' });
    assert('frames' in result);
    for (const [index, frame] of result.frames.entries()) {
      expect
        .soft(frame.issues)
        .not.toContainEqual(expect.objectContaining({ kind: 'media_decode_failed' }));
      const html = f.capture.mock.calls[index]?.[0];
      expect.soft(html?.includes('data:image/png;base64,' + png.toString('base64'))).toBe(true);
    }
  }
});

it('大纲只按时间返回前 50 条未处理批注，接受修改卡后保留圈选并移出待办', async () => {
  const f = await openWork();
  const region = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
  await f.command(narration('voice', '文案', 0, 60_000));
  const notes = Array.from({ length: 51 }, (_, i) => ({
    id: 'note-' + i,
    atTick: i + 1,
    text: '核对 ' + i,
    ...(i === 0 && { clipId: 'voice', durationTicks: 30_000 }),
  }));
  await f.command([
    {
      type: 'add_annotation',
      annotation: { id: 'past', atTick: 0, text: '已检查', status: 'resolved' },
    },
    ...notes.toReversed().map((note): WorkCommand => ({
      type: 'add_annotation',
      annotation: { ...note, status: 'open', region },
    })),
  ]);
  const outline = await f.outline();
  expect(outline.annotations).toEqual(notes.slice(0, 50));
  expect(outline.annotationsTruncated).toBe(true);
  const first = outline.annotations?.[0];
  assert(first);
  const before = f.manifest();
  const resolved = {
    id: first.id,
    atTick: first.atTick,
    clipId: first.clipId,
    text: first.text,
    status: 'resolved',
  };
  const { card } = await f.edit({
    summary: '标记已处理',
    commands: [{ type: 'update_annotation', annotation: resolved }],
  });
  expect(card.status).toBe('pending');
  expect(f.manifest()).toBe(before);
  await f.review(card.cardId, 'accept');
  expect(f.work().annotations).toContainEqual({ ...resolved, region, durationTicks: 30_000 });
  const after = await f.outline();
  expect(after.annotations).toEqual(notes.slice(1));
  expect(after.annotationsTruncated).toBeUndefined();
});

it('按路径、采用候选或出处查看片段，可一次并读', async () => {
  const f = await openWork();
  const path = 'scenes/current.ts';
  const source = 'export function evalFrame(){return "<svg/>"}';
  writeFileSync(join(f.directory, path), source);
  const entry = {
    id: 'binding',
    licenseStatus: 'unconfirmed',
    source: { kind: 'code', file: 'src/demo.ts', startLine: 1, endLine: 1 },
  };
  await f.command(
    add(
      'main',
      clip('example', { kind: 'custom_scene', path, props: {} }, 0, 60_000, {
        provenance: [entry],
      }),
    ),
  );

  const detail = await f.call('inspect_work', {
    path,
    clipId: 'example',
    includeSource: true,
    includeProvenance: true,
    source: 'demo.ts',
  });
  expect(detail.sceneSource).toEqual({ path, source });
  expect(detail.clips?.[0]).toMatchObject({
    source: { path, source },
    provenance: [{ clipId: 'example', provenance: entry }],
  });
  expect((await f.call('inspect_work', { source: 'demo.ts' })).provenance).toEqual([
    { clipId: 'example', provenance: entry },
  ]);
  expect(
    (
      await f.call('inspect_work', {
        clipId: 'example',
        includeProvenance: true,
        source: 'else.ts',
      })
    ).clips?.[0]?.provenance,
  ).toEqual([]);
});

it('大纲给出作品、时长和待审状态，语音档只输出公开摘要', async () => {
  const f = await openWork();
  await f.command(narration('hello', '你好。', 0, 60_000));
  await f.edit({ ops: [{ op: 'update_clip', clipId: 'hello', durationSec: 2 }] });
  const outline = await f.outline();
  expect(outline).toMatchObject({
    title: '导演工具工作区',
    totalDurationTicks: 60_000,
    pendingCardCount: 1,
  });
  expect(outline.tracks.find(({ id }) => id === 'voice')?.clips).toMatchObject([
    { id: 'hello', locked: false },
  ]);
  const { inventory: listed } = await f.outline();
  assert(listed);
  expect(listed).toMatchObject({
    assets: [],
    activeSpeechProfileId: speechProfile.id,
    speechProfiles: [
      {
        id: speechProfile.id,
        name: '配音 [已隐藏]',
        configured: true,
        hasSecret: true,
      },
    ],
  });
  expect(listed.speechProfiles).toHaveLength(1);
  expect(listed.speechProfiles[0]).not.toHaveProperty('baseUrl');
  for (const secret of [
    ...tokenSecrets,
    'private-other-token',
    'apiKey',
    'accessToken',
    'headers',
    'X-Private',
  ]) {
    expect(JSON.stringify(listed)).not.toContain(secret);
  }
});

it('源码只读取正式或暂存文件，拒绝不存在、越界、软链接和硬链接', async () => {
  const f = await openWork();
  const source = 'export function renderFrame() { return "<svg/>" }';
  const outside = join(f.root, 'outside.ts');
  writeFileSync(outside, 'private');
  fixtureLink(outside, join(f.directory, 'scenes/link.ts'));
  const before = f.manifest();
  for (const path of ['scenes/published.ts', 'scenes/.staging/candidate.ts']) {
    writeFileSync(join(f.directory, path), source);
    expect(await f.call('inspect_work', { path })).toEqual({ sceneSource: { path, source } });
  }
  await expect(f.call('inspect_work', { path: 'scenes/missing.ts' })).rejects.toThrow('文件不存在');
  await expect(f.call('inspect_work', { path: 'scenes/link.ts' })).rejects.toThrow('链接或越界');
  await expect(f.call('inspect_work', { path: 'scenes/../outside.ts' })).rejects.toThrow();
  linkSync(outside, join(f.directory, 'scenes/hard.ts'));
  await expect(f.call('inspect_work', { path: 'scenes/hard.ts' })).rejects.toThrow('独立源码文件');
  expect(f.manifest()).toBe(before);
});

it('源码读取拒绝目录别名、过大文件和校验后被换入的普通文件', async () => {
  const f = await openWork();
  const external = join(f.root, 'external');
  mkdirSync(external);
  writeFileSync(join(external, 'same.ts'), '外部内容');
  fixtureLink(external, join(f.directory, 'scenes/alias'));
  await expect(f.call('inspect_work', { path: 'scenes/alias/same.ts' })).rejects.toThrow(
    '链接或越界',
  );
  writeFileSync(join(f.directory, 'scenes/large.ts'), Buffer.alloc(2 * 1024 * 1024 + 1));
  await expect(f.call('inspect_work', { path: 'scenes/large.ts' })).rejects.toThrow('超过 2 MiB');

  const relative = 'scenes/swapped.ts';
  const path = join(f.directory, relative);
  writeFileSync(path, '已校验源码');
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  let replaced = false;
  vi.mocked(openSync).mockImplementation((name, ...args) => {
    // macOS 会展开临时目录别名，Linux 经父目录描述符打开，只有末级文件名在各平台一致。
    if (!replaced && typeof name === 'string' && basename(name) === basename(path)) {
      replaced = true;
      renameSync(path, join(f.directory, 'scenes/original.ts'));
      writeFileSync(path, '换入的源码');
    }
    return fs.openSync(name, ...args);
  });
  try {
    await expect(f.call('inspect_work', { path: relative })).rejects.toThrow(
      '自定义画面路径已变化',
    );
    expect(replaced).toBe(true);
  } finally {
    vi.mocked(openSync).mockImplementation(fs.openSync);
  }
});

it('大纲和单段、批量详情都给出从原始刻度独立换算的秒数', async () => {
  const f = await openWork();
  await f.command(narration('vo', '开场', 560_000, 680_000));
  const expected = {
    id: 'vo',
    range: { startTick: 560_000, endTick: 680_000 },
    startSeconds: 9.333333,
    endSeconds: 11.333333,
    durationSeconds: 2,
  };
  const outline = await f.outline();
  expect(outline.tracks.flatMap((t) => t.clips)).toMatchObject([expected]);
  expect(await f.call('inspect_work', { clipId: 'vo' })).toMatchObject({
    clips: [{ clip: expected }],
  });
  expect(await f.call('inspect_work', { clipIds: ['vo'] })).toMatchObject({
    clips: [{ clip: expected }],
  });
});

it('inspect_work 只按当前驱动的内置音色 ID 返回名称，克隆音色和其他驱动的 ID 不推断', async () => {
  const f = await openWork();
  const preset = 'Chinese_casual_instructor_nv1';
  const apiKey = 'synthetic-minimax-secret';
  for (const voice of [preset, 'clone-nv1', 'alloy']) {
    await f.host.dispatch({
      type: 'save_speech_profile',
      profile: { id: 'mini', name: '讲解', driver: 'minimax_tts', enabled: true, apiKey, voice },
    });
    const summary = (await f.outline()).inventory?.speechProfiles.find(({ id }) => id === 'mini');
    expect(summary).toMatchObject({ voice, hasSecret: true });
    expect(summary).not.toHaveProperty('apiKey');
    expect(JSON.stringify(summary)).not.toContain(apiKey);
    if (voice === preset) expect(summary).toHaveProperty('voiceLabel', '轻松讲解（男 · 推荐）');
    else expect(summary).not.toHaveProperty('voiceLabel');
  }
});
