import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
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
