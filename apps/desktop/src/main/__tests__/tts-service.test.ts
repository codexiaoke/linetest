import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { PronunciationRule, SpeechProfile, WorkCommand } from '@linetest/contracts';
import { coreDomain } from '../ports.js';
import { SessionLog } from '../session-log.js';
import {
  batchSynthesizeNarrationDraft,
  generateNarration,
  proposeNarration,
  withNarrationDrafts,
  type TtsSynthesizer,
} from '../tts-service.js';
import { saveRecordedVoiceClip } from '../work-inserts.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';
import { cleanNarrationWav, narrationPcm } from '../wav.js';
import { acceptEdit, currentWork, tone, voiceClip, withMediaWork } from './media-fixtures.js';

it('多句逐句缓存，沿用重复词锚点，以真实采样长度归档并一次撤销、重做', async () => {
  const synth = vi.fn(async (text: string) => tone(text.startsWith('中点') ? 4000 : 2000));
  await withMediaWork(
    async (host, directory) => {
      const clip = voiceClip('v', '中点，中点。Hello world!');
      const payload = clip.takes[0]?.payload;
      if (payload?.kind !== 'narration') throw Error('缺少旁白');
      payload.words = [
        { id: 'w-mid', text: '中点', startTick: 0, endTick: 20 },
        { id: 'w-mid-2', text: '中点', startTick: 20, endTick: 40 },
      ];
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'voice', clip },
      });
      const overlay = {
        ...voiceClip('card', '标注'),
        anchor: { targetClipId: 'v', cueId: 'w-mid-2', offsetTicks: 5 },
      };
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'overlay', clip: overlay },
      });
      const before = currentWork(host);
      const editor = host['current']?.editor;
      if (!editor) throw Error('缺少作品');
      await generateNarration(editor, 'v', 'Test', synth);
      const after = currentWork(host);
      expect(synth.mock.calls.map((c) => c[0])).toEqual(['中点，中点。', 'Hello world!']);
      const sentenceKey = createHash('sha256').update('中点，中点。\0Test').digest('hex');
      expect(existsSync(join(directory, '.linetest/tts-cache', sentenceKey + '.wav'))).toBe(true);
      const asset = after.assets[0];
      expect(asset).toMatchObject({
        kind: 'audio',
        licenseStatus: 'owned',
        durationTicks: 45000,
        location: {
          kind: 'archived',
          path: expect.stringMatching(/^assets\/tts-[a-f0-9]{12}\.wav$/),
        },
      });
      if (!asset) throw Error('缺少归档');
      const bytes = readFileSync(join(directory, asset.location.path));
      expect(asset.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(narrationPcm(bytes).frames).toBe(6000);
      const generated = after.tracks.find((t) => t.kind === 'voice')?.clips[0];
      expect(generated).toMatchObject({
        activeTakeId: 'a',
        range: { startTick: 30000, endTick: 75000 },
      });
      const p = generated?.takes[0]?.payload;
      if (p?.kind !== 'narration') throw Error('缺少生成的旁白');
      expect(p.assetId).toBe(asset.id);
      expect(p.words.filter((w) => w.text === '中点').map((w) => w.id)).toEqual([
        'w-mid',
        'w-mid-2',
      ]);
      expect(p.words.find((w) => w.text === 'Hello')?.startTick).toBe(30000);
      expect(p.words.at(-1)?.endTick).toBe(45000);
      p.words.forEach((w, i) => {
        expect(w.startTick).toBe(p.words[i - 1]?.endTick ?? 0);
        expect(w.endTick).toBeGreaterThan(w.startTick);
      });
      const view = host.getSnapshot().view;
      expect(view.status === 'base' && view.timeline.unresolved).toEqual([]);
      expect(
        view.status === 'base' &&
          view.timeline.clips.find((c) => c.clipId === 'card')?.range.startTick,
      ).toBe(30005 + (p.words.find((w) => w.id === 'w-mid-2')?.startTick ?? -1));
      await generateNarration(editor, 'v', 'Test', synth);
      expect(synth).toHaveBeenCalledTimes(2);
      expect(host.getSnapshot().undoCount).toBe(3);
      await host.dispatch({ type: 'undo' });
      expect(currentWork(host)).toEqual(before);
      await host.dispatch({ type: 'redo' });
      expect(currentWork(host)).toEqual(after);
      const next = {
        ...clip.takes[0],
        id: 'b',
        payload: { kind: 'narration', text: '中点，中点。New sentence!', words: [] },
      };
      await host.dispatch({
        type: 'command',
        command: { type: 'add_take', clipId: 'v', take: next },
      });
      await host.dispatch({
        type: 'command',
        command: { type: 'switch_take', clipId: 'v', takeId: 'b' },
      });
      await generateNarration(editor, 'v', 'Test', synth);
      expect(synth.mock.calls.map((c) => c[0])).toEqual([
        '中点，中点。',
        'Hello world!',
        'New sentence!',
      ]);
      expect(readdirSync(join(directory, '.linetest/tts-cache'))).toHaveLength(3);
    },
    { ttsSynthesizer: synth },
  );
});

it('锁定旁白及无效输出在登记前拒绝，可重试；同指纹外部音频沿用原登记与授权', async () => {
  const wav = tone();
  const synth = vi.fn(async () => wav).mockResolvedValueOnce(Buffer.from('bad'));
  await withMediaWork(
    async (host, directory, root) => {
      const path = join(root, 'sound.wav');
      writeFileSync(path, cleanNarrationWav(wav).wav);
      await host.dispatch({ type: 'import_asset', filePath: path });
      const imported = currentWork(host).assets[0];
      if (!imported) throw Error('缺少外部音频');
      const original = { ...imported, licenseStatus: 'restricted' as const };
      await host.dispatch({ type: 'command', command: { type: 'update_asset', asset: original } });
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '测试。') },
      });
      const editor = host['current']?.editor;
      if (!editor) throw Error('缺少作品');
      const generate = () => generateNarration(editor, 'v', undefined, synth);
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: 'v' } });
      await expect(generate()).rejects.toThrow('定稿');
      expect(synth).not.toHaveBeenCalled();
      expect(existsSync(join(directory, '.linetest/tts-cache'))).toBe(false);
      await host.dispatch({ type: 'command', command: { type: 'unlock_clip', clipId: 'v' } });
      await expect(generate()).rejects.toThrow('WAVE');
      expect(readdirSync(join(directory, '.linetest/tts-cache'))).toEqual([]);
      await generate();
      await generate();
      expect(synth).toHaveBeenCalledTimes(2);
      expect(currentWork(host).assets).toEqual([original]);
      expect(
        readdirSync(join(directory, 'assets')).filter((path) => path.endsWith('.wav')),
      ).toEqual([]);
      await host.dispatch({ type: 'undo' });
      expect(currentWork(host).assets).toEqual([original]);
    },
    { ttsSynthesizer: synth },
  );
});

it('单句配音卡在人工原地改词后拒绝投影、试看和接受', async () => {
  await withNarrationEditor(async (editor) => {
    const clip = voiceClip('v', '初稿。');
    const original = clip.takes[0]?.payload;
    if (original?.kind !== 'narration') throw Error('缺少旁白');
    original.words = [{ id: 'draft-word', text: '初稿', startTick: 180_000, endTick: 190_000 }];
    editor.command({ type: 'add_clip', trackId: 'voice', clip });
    const { card } = await proposeNarration(
      editor,
      clip.id,
      {
        keepPreviousTake: false,
        text: '智能体配音。',
      },
      async () => tone(),
    );
    expect(card.commands.map(({ type }) => type)).toEqual(['add_take', 'switch_take', 'trim_clip']);
    editor.command({ type: 'edit_take', clipId: clip.id, takeId: 'a', text: '人工修订过的初稿。' });
    const manuallyEdited = generatedClip(editor).takes[0];
    expect(manuallyEdited?.payload).toMatchObject({
      text: '人工修订过的初稿。',
      words: original.words,
    });
    const before = editor.repo.work;
    expect(() => editor.previewCard(card.cardId)).toThrow('旁白原稿或时间轴已变更');
    for (const action of ['preview', 'accept'] as const) {
      expect(() => editor.review(card.cardId, action)).toThrow('旁白原稿或时间轴已变更');
    }
    expect(editor.repo.work).toBe(before);
    expect(generatedClip(editor).activeTakeId).toBe('a');
  });
});

it('历史配音卡含删除旧候选时拒绝应用，仍可拒绝该卡', async () => {
  await withNarrationEditor(async (editor) => {
    const clip = voiceClip('v', '当前人工稿。');
    editor.command({ type: 'add_clip', trackId: 'voice', clip });
    const { card } = await proposeNarration(editor, clip.id, {}, async () => tone());
    const { message } = editor.log.card(card.cardId);
    editor.log.replace(
      editor.log.withCard(message, {
        ...card,
        commands: [...card.commands, { type: 'remove_take', clipId: clip.id, takeId: 'a' }],
      }),
    );
    expect(() => editor.review(card.cardId, 'accept')).toThrow('旧版配音卡');
    expect(generatedClip(editor)).toEqual(clip);
    editor.review(card.cardId, 'reject');
    expect(editor.log.card(card.cardId).card.status).toBe('rejected');
  });
});

it('接受配音卡前重新校验同轨范围，拒绝与制卡后插入的旁白重叠', async () => {
  await withNarrationEditor(async (editor) => {
    const clip = voiceClip('v', '测试。', 0);
    clip.range.endTick = 30_000;
    editor.command({ type: 'add_clip', trackId: 'voice', clip });
    const { card } = await proposeNarration(editor, clip.id, {}, async () => tone());
    editor.command({
      type: 'add_clip',
      trackId: 'voice',
      clip: voiceClip('inserted', '后加', 45_000),
    });
    expect(() => editor.review(card.cardId, 'accept')).toThrow('同轨片段重叠');
    expect(generatedClip(editor)).toEqual(clip);
    expect(editor.repo.work.assets).toEqual([]);
  });
});

it('待审 WAV 带有 RIFF 边界外字节时禁止试看和接受', async () => {
  await withNarrationEditor(async (editor) => {
    const clip = voiceClip('v', '测试。');
    editor.command({ type: 'add_clip', trackId: 'voice', clip });
    const { card } = await proposeNarration(editor, clip.id, {}, async () => tone());
    const dirty = Buffer.concat([cleanNarrationWav(tone()).wav, Buffer.from('old-upstream-token')]);
    const digest = createHash('sha256').update(dirty).digest('hex');
    const draftId = `tts-draft-1dbe32eb-b959-4cd4-aca8-6314e5825bf3-${digest}`;
    writeFileSync(join(editor.repo.directory, '.linetest/pending-audio', draftId + '.wav'), dirty);
    const { message } = editor.log.card(card.cardId);
    const commands = card.commands.map((command) =>
      command.type === 'add_take' && command.take.payload.kind === 'narration'
        ? {
            ...command,
            take: {
              ...command.take,
              payload: {
                ...command.take.payload,
                assetId: draftId,
              },
            },
          }
        : command,
    );
    editor.log.replace(editor.log.withCard(message, { ...card, commands }));
    expect(() => editor.review(card.cardId, 'preview')).toThrow('附加数据');
    expect(() => editor.review(card.cardId, 'accept')).toThrow('附加数据');
  });
});

it.each(['ripple', 'compress_gaps'] as const)(
  '以新词锚排时（%s），即使时长不变也移开被撞的旁白并保护跨轨定稿',
  async (retimeStrategy) => {
    await withNarrationEditor(async (editor) => {
      const target = voiceClip('target', '词', 0);
      target.range.endTick = 60_000;
      const payload = target.takes[0]?.payload;
      if (payload?.kind !== 'narration') throw Error('缺少旁白');
      payload.words = [{ id: 'word-anchor', text: '词', startTick: 50_000, endTick: 55_000 }];
      const next = voiceClip('next', '同轨后句', 80_000);
      next.range.endTick = 110_000;
      next.anchor = { targetClipId: target.id, cueId: 'word-anchor', offsetTicks: 30_000 };
      next.cues = [{ id: 'begin', label: '起点', atTick: 0 }];
      const overlay = voiceClip('locked-overlay', '跨轨标注', 80_000);
      overlay.anchor = { targetClipId: next.id, cueId: 'begin', offsetTicks: 0 };
      overlay.locks.locked = true;
      editor.command([
        { type: 'add_clip', trackId: 'voice', clip: target },
        { type: 'add_clip', trackId: 'voice', clip: next },
        { type: 'add_clip', trackId: 'overlay', clip: overlay },
      ]);
      const synth = async () => ({
        wav: tone(),
        words: [{ id: 'provided', text: '词', startTick: 12_000, endTick: 50_000 }],
      });
      const before = editor.repo.work;
      await expect(generateNarration(editor, target.id, { retimeStrategy }, synth)).rejects.toThrow(
        /定稿锁.*locked-overlay/u,
      );
      expect(editor.repo.work).toBe(before);
      editor.command({ type: 'unlock_clip', clipId: overlay.id });

      const { card } = await proposeNarration(editor, target.id, { retimeStrategy }, synth);
      expect(card.commands.map(({ type }) => type)).toEqual([
        'add_take',
        'switch_take',
        'move_clip',
      ]);
      editor.review(card.cardId, 'accept');
      const range = (id: string) =>
        editor.view().timeline.clips.find(({ clipId }) => id === clipId)?.range;
      expect(range(target.id)?.endTick).toBe(60_000);
      expect(range(next.id)?.startTick).toBe(60_000);
      expect(range(overlay.id)?.startTick).toBe(60_000);
    });
  },
);

it('单句配音变短时 ripple 前移收拢并保留停顿，compress_gaps 保持原位，定稿锁整组拦截', async () => {
  await withNarrationEditor(async (editor) => {
    const first = voiceClip('first', '第一句。', 0);
    first.range.endTick = 120_000;
    const second = voiceClip('second', '第二句。', 150_000);
    second.range.endTick = 270_000;
    editor.command([
      { type: 'add_clip', trackId: 'voice', clip: first },
      { type: 'add_clip', trackId: 'voice', clip: second },
    ]);
    // tone() 生成 1 秒（60,000 ticks）音频，比占位 2 秒短 1 秒
    const compressed = await proposeNarration(
      editor,
      first.id,
      { retimeStrategy: 'compress_gaps' },
      async () => tone(),
    );
    expect(compressed.card.commands.map(({ type }) => type)).toEqual([
      'add_take',
      'switch_take',
      'trim_clip',
    ]);
    editor.review(compressed.card.cardId, 'reject');

    const rippled = await proposeNarration(
      editor,
      first.id,
      { retimeStrategy: 'ripple' },
      async () => tone(),
    );
    expect(rippled.card.commands.map(({ type }) => type)).toEqual([
      'add_take',
      'switch_take',
      'trim_clip',
      'move_clip',
    ]);
    editor.review(rippled.card.cardId, 'accept');
    const range = (id: string) =>
      editor.view().timeline.clips.find(({ clipId }) => id === clipId)?.range;
    expect(range(first.id)).toEqual({ startTick: 0, endTick: 60_000 });
    expect(range(second.id)).toEqual({ startTick: 90_000, endTick: 210_000 });

    // 锁定后句再把首句缩到 0.5 秒（30,000 ticks，换音色避开缓存），ripple 必须被定稿锁拦截且不改作品
    editor.command({ type: 'lock_clip', clipId: second.id });
    const before = editor.repo.work;
    await expect(
      generateNarration(
        editor,
        first.id,
        { voice: 'fast-voice', retimeStrategy: 'ripple' },
        async () => tone(4000),
      ),
    ).rejects.toThrow(/定稿锁.*second/u);
    expect(editor.repo.work).toBe(before);
  });
});

it.each([
  { id: 'external-id', text: 'unrelated-service-token', startTick: 0, endTick: 100 },
  { id: 'external-id', text: '朗读', startTick: 0, endTick: 61_000 },
])('PCM 归档无附加字节，缓存不写入未对齐的词表 %#', async (word) => {
  await withNarrationEditor(async (editor) => {
    const clip = voiceClip('v', '朗读');
    editor.command({ type: 'add_clip', trackId: 'voice', clip });
    const clean = cleanNarrationWav(tone()).wav;
    const dirty = Buffer.concat([clean, Buffer.from('trailing-token')]);
    await generateNarration(editor, clip.id, {}, async () => ({ wav: dirty, words: [word] }));
    const directory = editor.repo.directory;
    const cache = join(directory, '.linetest', 'tts-cache');
    const files = readdirSync(cache);
    expect(files).toEqual([expect.stringMatching(/\.wav$/u)]);
    expect(readFileSync(join(cache, files[0] ?? 'missing'))).toEqual(clean);
    const [asset] = editor.repo.work.assets;
    if (!asset) throw Error('缺少归档');
    expect(readFileSync(join(directory, asset.location.path))).toEqual(clean);
  });
});

it('MCP 合成缓存忽略配置和请求里的无效语速', async () => {
  await withNarrationEditor(async (editor) => {
    const clip = voiceClip('v', '本地朗读。');
    editor.command({ type: 'add_clip', trackId: 'voice', clip });
    const profile: SpeechProfile = {
      id: 'local',
      name: '本机',
      driver: 'mcp_speech',
      enabled: true,
      extra: { command: 'synthetic' },
      speed: 1.1,
    };
    const mcpSynthesizer = vi.fn(async () => ({ wav: tone() }));
    await generateNarration(editor, clip.id, { profile, gateway: { mcpSynthesizer } });
    await generateNarration(editor, clip.id, {
      profile: { ...profile, speed: 0.7 },
      speed: 1.5,
      gateway: { mcpSynthesizer },
    });
    expect(mcpSynthesizer).toHaveBeenCalledOnce();
  });
});

it.runIf(process.platform === 'darwin')(
  'macOS 系统真实配音生成含有声音的 44.1 kHz PCM',
  async () => {
    await withMediaWork(async (host) => {
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '测试配音。') },
      });
      await acceptEdit(host, 'propose_narration', {
        mode: 'synthesize',
        clipIds: ['v'],
        voice: 'missing-synthetic-voice',
      });
      const asset = currentWork(host).assets[0];
      if (!asset) throw Error('缺少系统配音');
      const { bytes } = await host.readAsset(asset.id);
      const pcm = narrationPcm(Buffer.from(bytes));
      expect(pcm.sampleRate).toBe(44100);
      expect(pcm.bits).toBe(16);
      expect(pcm.durationTicks).toBeGreaterThan(0);
      expect(pcm.samples.some((v) => v !== 0)).toBe(true);
    });
  },
);

it('级联锁拒绝后只保留句缓存，解锁可重试；缩短时保留其他候选的词及顺序', async () => {
  const synth = vi.fn(async () => tone(4000));
  await withMediaWork(
    async (host, directory) => {
      const clip = voiceClip('v', '开头中点。');
      const active = clip.takes[0];
      if (active?.payload.kind !== 'narration') throw Error('缺少旁白');
      active.payload.words = [{ id: 'w-mid', text: '中点', startTick: 80000, endTick: 90000 }];
      const alternate = {
        ...active,
        id: 'b',
        payload: {
          kind: 'narration' as const,
          text: '候选',
          words: [{ id: 'saved', text: '候选', startTick: 105000, endTick: 115000 }],
        },
      };
      clip.takes.push(alternate);
      const target = voiceClip('locked', '说明');
      target.anchor = { targetClipId: clip.id, cueId: 'w-mid', offsetTicks: 0 };
      target.locks.locked = true;
      for (const [trackId, value] of [
        ['voice', clip],
        ['overlay', target],
      ] as const)
        await host.dispatch({
          type: 'command',
          command: { type: 'add_clip', trackId, clip: value },
        });
      const editor = host['current']?.editor;
      if (!editor) throw Error('缺少作品');
      const generate = () => generateNarration(editor, clip.id, undefined, synth);
      await expect(generate()).rejects.toThrow('定稿');
      expect(currentWork(host).assets).toHaveLength(0);
      expect(readdirSync(join(directory, 'assets')).filter((f) => f.endsWith('.wav'))).toEqual([]);
      await host.dispatch({ type: 'command', command: { type: 'unlock_clip', clipId: target.id } });
      await generate();
      const takes = currentWork(host).tracks.find((t) => t.kind === 'voice')?.clips[0]?.takes;
      expect(takes?.map((t) => t.id)).toEqual(['a', 'b']);
      expect(takes?.[1]).toEqual(alternate);
      expect(synth).toHaveBeenCalledOnce();
    },
    { ttsSynthesizer: synth },
  );
});

async function withNarrationEditor(
  run: (editor: WorkEditor) => Promise<void>,
  pronunciationDict: PronunciationRule[] = [],
) {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'linetest-narration-')));
  const initial = coreDomain.create('配音测试', '16:9');
  const repo = WorkRepository.create(directory, { ...initial, pronunciationDict });
  try {
    await run(
      new WorkEditor(
        repo,
        new SessionLog(repo.index, () => {}),
        withNarrationDrafts(coreDomain, repo.directory),
        () => {},
      ),
    );
  } finally {
    repo.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function generatedClip(editor: WorkEditor) {
  const clip = editor.repo.work.tracks.find((track) => track.id === 'voice')?.clips[0];
  if (!clip) throw Error('测试作品缺少旁白');
  return clip;
}

it('显示字幕保留原文，朗读使用作品词典，原生时间映射回原词且复用缓存和锚点', async () => {
  const text = '  **GPU** 加速。\n';
  const synth = vi.fn(async () => ({
    wav: tone(),
    words: [
      { id: 'service-1', text: '图形', startTick: 1200, endTick: 6000 },
      { id: 'service-2', text: '处理器', startTick: 6100, endTick: 12000 },
      { id: 'service-3', text: '加速', startTick: 18000, endTick: 34000 },
    ],
  }));
  await withNarrationEditor(
    async (editor) => {
      const clip = voiceClip('v', text);
      const payload = clip.takes[0]?.payload;
      if (payload?.kind !== 'narration') throw Error('测试作品缺少旁白');
      payload.words = [
        { id: 'gpu-id', text: '**GPU**', startTick: 1, endTick: 9000 },
        { id: 'speed-id', text: '加速', startTick: 9000, endTick: 15000 },
      ];
      editor.command({ type: 'add_clip', trackId: 'voice', clip });
      await generateNarration(editor, 'v', 'Test', synth);
      expect(synth).toHaveBeenCalledWith('图形处理器 加速。', 'Test');
      const generated = generatedClip(editor).takes[0]?.payload;
      expect(generated).toMatchObject({
        text,
        words: [
          { id: 'gpu-id', text: 'GPU', startTick: 1200, endTick: 12000 },
          { id: 'speed-id', text: '加速', startTick: 18000, endTick: 34000 },
          { text: '。', startTick: 34000, endTick: 60000 },
        ],
      });
      const undoCount = editor.undoCount;
      await generateNarration(editor, 'v', 'Test', synth);
      expect(synth).toHaveBeenCalledOnce();
      expect(generatedClip(editor).takes[0]?.payload).toEqual(generated);
      expect(editor.undoCount).toBe(undoCount);
    },
    [{ id: 'gpu', term: 'GPU', reading: '图形处理器' }],
  );
});

it('换配置 ID、驱动、音色、倍速或读音会隔离逐句配音缓存', async () => {
  const synth = vi.fn<TtsSynthesizer>(async () => tone());
  await withNarrationEditor(async (editor) => {
    editor.command({ type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '**GPU**。') });
    const profile: SpeechProfile = {
      id: 'test-profile',
      name: '测试配置',
      driver: 'openai_compat',
      enabled: true,
      apiKey: 'offline-key',
      voice: 'A',
    };
    await generateNarration(editor, 'v', { profile }, synth);
    await generateNarration(editor, 'v', { profile }, synth);
    expect(synth).toHaveBeenCalledOnce();
    await generateNarration(editor, 'v', { profile: { ...profile, id: 'other-profile' } }, synth);
    await generateNarration(editor, 'v', { profile: { ...profile, driver: 'fish_audio' } }, synth);
    await generateNarration(editor, 'v', { profile, voice: 'B' }, synth);
    await generateNarration(editor, 'v', { profile, speed: 1.2 }, synth);
    await generateNarration(
      editor,
      'v',
      { profile, pronunciationDict: [{ id: 'gpu', term: 'GPU', reading: '显卡' }] },
      synth,
    );
    expect(synth.mock.calls).toEqual([
      ['GPU。', 'A'],
      ['GPU。', 'A'],
      ['GPU。', 'A'],
      ['GPU。', 'B'],
      ['GPU。', 'A'],
      ['显卡。', 'A'],
    ]);
  });
});

it('保留上一版时排时与新候选一起生效，旧候选词表和归档保持可读', async () => {
  await withNarrationEditor(async (editor) => {
    editor.command({ type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '保留旧配音。') });
    await generateNarration(editor, 'v', 'original', async () => tone());
    const before = generatedClip(editor);
    const retimeCommands = vi.fn((clipId: string, durationTicks: number): WorkCommand[] => [
      {
        type: 'trim_clip',
        clipId,
        range: {
          startTick: before.range.startTick,
          endTick: before.range.startTick + durationTicks,
        },
      },
    ]);
    await generateNarration(editor, 'v', undefined, async () => tone(4000), {
      voice: 'new',
      keepPreviousTake: true,
      retimeCommands,
    });
    const after = generatedClip(editor);
    expect(retimeCommands).toHaveBeenCalledWith('v', 30_000);
    expect(after.range.endTick - after.range.startTick).toBe(30_000);
    expect(after.takes).toHaveLength(2);
    expect(after.takes[0]).toEqual(before.takes[0]);
    expect(after.activeTakeId).toBe(after.takes[1]?.id);
    expect(after.activeTakeId).not.toBe(before.activeTakeId);
    expect(editor.repo.work.assets).toHaveLength(2);
  });
});

it('配音提案朗读清理后的文本，审批前保留原候选，接受后采用新的字幕与音频', async () => {
  const synth = vi.fn<TtsSynthesizer>(async () => tone());
  await withNarrationEditor(async (editor) => {
    const original = voiceClip('v', '原旁白。');
    editor.command({ type: 'add_clip', trackId: 'voice', clip: original });
    const displayText = ' **GPU** 加速。 ';
    const result = await proposeNarration(
      editor,
      'v',
      {
        text: displayText,
        pronunciationDict: [{ id: 'gpu', term: 'GPU', reading: '显卡' }],
      },
      synth,
    );
    expect(synth).toHaveBeenCalledWith('显卡 加速。', undefined);
    expect(result.card.status).toBe('pending');
    expect(generatedClip(editor)).toEqual(original);
    editor.review(result.card.cardId, 'accept');
    const accepted = generatedClip(editor);
    expect(accepted.takes[0]).toEqual(original.takes[0]);
    expect(accepted.takes.find((take) => take.id === accepted.activeTakeId)?.payload).toMatchObject(
      {
        text: displayText,
        assetId: result.audioAssetId,
      },
    );
  });
});

it('旁白入口将配置交给网关，缓存命中后无需再次请求', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new Uint8Array(tone())));
  vi.stubGlobal('fetch', fetch);
  try {
    await withNarrationEditor(async (editor) => {
      editor.command({ type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '**网关**。') });
      const profile: SpeechProfile = {
        id: 'gateway',
        name: '测试网关',
        driver: 'openai_compat',
        enabled: true,
        apiKey: 'offline-key',
        baseUrl: 'https://speech.example/v1',
        voice: 'test',
      };
      await generateNarration(editor, 'v', { profile, speed: 1.3 });
      await generateNarration(editor, 'v', { profile, speed: 1.3 });
      expect(fetch).toHaveBeenCalledOnce();
      const [url, req] = fetch.mock.calls[0] ?? [];
      expect(String(url)).toBe('https://speech.example/v1/audio/speech');
      expect(JSON.parse(String(req?.body))).toMatchObject({
        input: '网关。',
        voice: 'test',
        speed: 1.3,
      });
      expect(generatedClip(editor).takes[0]?.payload).toMatchObject({
        text: '**网关**。',
        assetId: editor.repo.work.assets[0]?.id,
      });
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(['直接配音', '配音提案', '批量配音', '绑定录音'])(
  '%s 换用完整新录音，清除旧原声取段',
  async (entry) => {
    await withNarrationEditor(async (editor) => {
      const clip = voiceClip('v', '口播');
      clip.range.endTick = clip.range.startTick + 60_000;
      const payload = clip.takes[0]?.payload;
      if (payload?.kind !== 'narration') throw Error('缺少旁白');
      payload.assetId = 'old';
      payload.sourceRange = { startTick: 120_000, endTick: 180_000 };
      editor.command([
        {
          type: 'register_asset',
          asset: {
            id: 'old',
            kind: 'audio',
            durationTicks: 240_000,
            sha256: 'a'.repeat(64),
            location: { kind: 'archived', path: 'assets/old.wav' },
            licenseStatus: 'owned',
          },
        },
        { type: 'add_clip', trackId: 'voice', clip },
      ]);
      const synth = async () => tone();
      if (entry === '直接配音') await generateNarration(editor, clip.id, {}, synth);
      else if (entry === '绑定录音')
        saveRecordedVoiceClip(editor, {
          type: 'save_recorded_voice',
          clipId: clip.id,
          startTick: 0,
          wavBase64: tone().toString('base64'),
        });
      else {
        const { card } =
          entry === '配音提案'
            ? await proposeNarration(editor, clip.id, {}, synth)
            : await batchSynthesizeNarrationDraft(editor, { clipIds: [clip.id] }, synth);
        expect(generatedClip(editor)).toEqual(clip);
        editor.review(card.cardId, 'accept');
      }
      const current = generatedClip(editor);
      const next = current.takes.find((take) => take.id === current.activeTakeId)?.payload;
      if (next?.kind !== 'narration') throw Error('缺少新配音');
      expect(next.assetId).toBeTruthy();
      expect(next.assetId).not.toBe('old');
      expect(next.sourceRange).toBeUndefined();
    });
  },
);
