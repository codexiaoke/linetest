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
  generateNarration,
  proposeNarration,
  withNarrationDrafts,
  type TtsSynthesizer,
} from '../tts-service.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';
import { narrationPcm } from '../wav.js';
import { currentWork, tone, voiceClip, withMediaWork } from './media-fixtures.js';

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
      await host.dispatch({ type: 'generate_tts', clipId: 'v', voice: 'Test' });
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
      await host.dispatch({ type: 'generate_tts', clipId: 'v', voice: 'Test' });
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
      await host.dispatch({ type: 'generate_tts', clipId: 'v', voice: 'Test' });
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

it('锁定旁白及无效输出在登记前拒绝，可重试；外部同指纹音频沿用原 ID 并归档', async () => {
  const wav = tone();
  const synth = vi.fn(async () => wav).mockResolvedValueOnce(Buffer.from('bad'));
  await withMediaWork(
    async (host, directory, root) => {
      const path = join(root, 'sound.wav');
      writeFileSync(path, wav);
      await host.dispatch({ type: 'import_asset', filePath: path });
      const original = currentWork(host).assets[0];
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '测试。') },
      });
      const request = { type: 'generate_tts', clipId: 'v' };
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: 'v' } });
      await expect(host.dispatch(request)).rejects.toThrow('定稿');
      expect(synth).not.toHaveBeenCalled();
      expect(existsSync(join(directory, '.linetest/tts-cache'))).toBe(false);
      await host.dispatch({ type: 'command', command: { type: 'unlock_clip', clipId: 'v' } });
      await expect(host.dispatch(request)).rejects.toThrow('WAVE');
      expect(readdirSync(join(directory, '.linetest/tts-cache'))).toEqual([]);
      await Promise.all([host.dispatch(request), host.dispatch(request)]);
      expect(synth).toHaveBeenCalledTimes(2);
      expect(currentWork(host).assets).toMatchObject([
        { id: original?.id, licenseStatus: 'owned', location: { kind: 'archived' } },
      ]);
      await host.dispatch({ type: 'undo' });
      expect(currentWork(host).assets).toEqual([original]);
    },
    { ttsSynthesizer: synth },
  );
});

it.runIf(process.platform === 'darwin')(
  'macOS 系统真实配音生成含有声音的 44.1 kHz PCM',
  async () => {
    await withMediaWork(async (host) => {
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '测试配音。') },
      });
      await host.dispatch({ type: 'generate_tts', clipId: 'v', voice: 'missing-synthetic-voice' });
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
      const request = { type: 'generate_tts', clipId: clip.id };
      await expect(host.dispatch(request)).rejects.toThrow('定稿');
      expect(currentWork(host).assets).toHaveLength(0);
      expect(readdirSync(join(directory, 'assets')).filter((f) => f.endsWith('.wav'))).toEqual([]);
      await host.dispatch({ type: 'command', command: { type: 'unlock_clip', clipId: target.id } });
      await host.dispatch(request);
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
