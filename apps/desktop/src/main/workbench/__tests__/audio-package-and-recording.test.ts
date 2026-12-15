import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  acceptCardRequest,
  acceptEdit,
  applyFixture,
  callDirector,
} from '../../__tests__/fixtures/media-fixtures.js';
import { OPENAI_SPEECH_PLUGIN_ID } from '../../domains/plugins/plugin-host.js';
import { narrationPcm } from '../../infra/media/wav.js';
import { addVoice, cards, opened, profile, voice, wav, withHost } from './audio-wiring-helpers.js';

it('BGM 自动建音轨、使用已解析片尾、去重归档并一键撤销', async () => {
  await withHost(async (host, directory) => {
    await host.dispatch({ type: 'create_work', directory, title: '底乐' });
    await addVoice(host, '片尾', 1_700_000, 1_800_000);
    applyFixture(host, { type: 'remove_track', trackId: 'audio' });
    const before = opened(host.getSnapshot()).work;
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '铺底乐',
      bgm: { presetId: 'minimal_focus' },
    });
    const work = opened(host.getSnapshot()).work;
    const track = work.tracks.find(({ kind }) => kind === 'audio');
    const asset = work.assets[0];
    if (!track || !asset) throw new Error('未登记底乐');
    expect(asset).toMatchObject({
      location: { path: /^assets\/bgm-minimal_focus-[a-f0-9]{12}\.wav$/u },
      licenseStatus: 'owned',
    });
    expect(narrationPcm(readFileSync(join(directory, asset.location.path)))).toMatchObject({
      channels: 2,
      durationTicks: 960_000,
    });
    expect(track.clips[0]).toMatchObject({
      range: { startTick: 0, endTick: 1_800_000 },
      takes: [
        {
          payload: {
            assetId: asset.id,
            playback: { mode: 'play', speed: 1, reverse: false, loop: true },
          },
        },
      ],
    });
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '铺底乐',
      bgm: {
        presetId: 'minimal_focus',
        trackId: track.id,
        loopToEnd: false,
      },
    });
    const again = opened(host.getSnapshot()).work;
    expect(again.assets).toEqual([asset]);
    const second = again.tracks.find(({ kind, id }) => kind === 'audio' && id !== track.id)
      ?.clips[0];
    expect(second?.takes[0]?.payload).not.toHaveProperty('playback.loop', true);
    expect(
      again.tracks.find(({ kind, id }) => kind === 'audio' && id !== track.id)?.clips[0],
    ).toMatchObject({
      range: { startTick: 0, endTick: 960_000 },
      takes: [{ payload: { assetId: asset.id } }],
    });
    expect(
      readdirSync(join(directory, 'assets'), { recursive: true, encoding: 'utf8' }).filter((path) =>
        path.endsWith('.wav'),
      ),
    ).toHaveLength(1);
    await host.dispatch({ type: 'undo' });
    expect(opened(host.getSnapshot()).work).toEqual(work);
    await host.dispatch({ type: 'undo' });
    expect(opened(host.getSnapshot()).work).toEqual(before);
    await host.dispatch({ type: 'redo' });
    expect(opened(host.getSnapshot()).work).toEqual(work);
    // 退回未登记状态后模拟归档目标已被占用，验收不能覆盖已有文件。
    await host.dispatch({ type: 'undo' });
    const filePath = join(directory, asset.location.path);
    const manifest = join(directory, 'linetest.json');
    const state = readFileSync(manifest, 'utf8');
    writeFileSync(filePath, 'synthetic conflicting bytes');
    await expect(
      acceptEdit(host, 'propose_auto_edit', {
        kind: 'audio_package',
        summary: '铺底乐',
        bgm: { presetId: 'minimal_focus' },
      }),
    ).rejects.toThrow('正式音频归档已被其他内容占用');
    expect(readFileSync(filePath, 'utf8')).toBe('synthetic conflicting bytes');
    expect(readFileSync(manifest, 'utf8')).toBe(state);
  });
});

it('导演分段换乐、留半秒空白、高潮提增益，混用自带音频与 64 个音效可整卡撤销', async () => {
  await withHost(async (host, directory, _config, root) => {
    await host.dispatch({ type: 'create_work', directory, title: '叙事配乐' });
    await addVoice(host, '解说', 0, 1_800_000);
    const path = join(root, '自带音乐.wav');
    const bytes = wav(2);
    writeFileSync(path, bytes);
    applyFixture(host, {
      type: 'register_asset',
      asset: {
        id: 'own',
        kind: 'audio',
        durationTicks: 120_000,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        licenseStatus: 'licensed',
        location: { kind: 'external', path },
      },
    });
    const before = opened(host.getSnapshot()).work;
    const pulse = { presetId: 'pulse_investigation', trackId: 'audio' };
    const result = await callDirector(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '揭秘前留半秒，高潮提升 4 dB',
      bgmSegments: [
        { ...pulse, startTick: 0, endTick: 300_000, gainDb: 0, fadeOutTicks: 18_000 },
        { ...pulse, startTick: 330_000, endTick: 600_000, gainDb: 4, fadeInTicks: 6_000 },
        { assetId: 'own', startTick: 600_000, endTick: 720_000, loop: false, fadeOutTicks: 3_000 },
        { presetId: 'editorial_groove', startTick: 720_000, endTick: 1_800_000 },
      ],
      sfx: Array.from({ length: 64 }, (_, i) => ({
        sfxId: 'bubble',
        startTick: 330_000 + i * 20_000,
      })),
      audioMix: { duckingEnabled: true, duckingGainDb: -7 },
    });
    if (!('card' in result) || !result.card) throw new Error('缺少配乐卡');
    expect(result.card.status).toBe('pending');
    expect(opened(host.getSnapshot()).work).toEqual(before);
    await host.dispatch(acceptCardRequest(host, result.card.cardId));
    const { work } = opened(host.getSnapshot());
    expect(work.audioMix).toMatchObject({ duckingGainDb: -7 });
    expect(work.assets).toHaveLength(4);
    expect(work.assets).toContainEqual(before.assets[0]);
    const music = work.tracks.find(({ id }) => id === 'audio')?.clips;
    expect(music).toMatchObject([
      {
        range: { startTick: 0, endTick: 300_000 },
        effects: [{ kind: 'gain', gainDb: 0, fadeOutTicks: 18_000 }],
      },
      {
        range: { startTick: 330_000, endTick: 600_000 },
        effects: [
          {
            kind: 'gain',
            gainDb: 4,
            fadeInTicks: 6_000,
            range: { startTick: 0, endTick: 270_000 },
          },
        ],
      },
      {
        range: { startTick: 600_000, endTick: 720_000 },
        takes: [{ payload: { assetId: 'own' } }],
        effects: [{ kind: 'gain', gainDb: 0, fadeOutTicks: 3_000 }],
      },
      {
        range: { startTick: 720_000, endTick: 1_800_000 },
        takes: [{ payload: { playback: { loop: true } } }],
      },
    ]);
    expect(music?.[2]?.takes[0]?.payload).not.toHaveProperty('playback.loop', true);
    const ids = music?.map((clip) => {
      const payload = clip.takes[0]?.payload;
      if (payload?.kind !== 'media') throw new Error('缺少底乐素材');
      return payload.assetId;
    });
    expect(ids?.[0]).toBe(ids?.[1]);
    expect(ids?.[0]).not.toBe(ids?.[3]);
    expect(
      work.tracks.filter((t) => t.kind === 'audio' && t.id !== 'audio').flatMap((t) => t.clips),
    ).toHaveLength(64);
    await host.dispatch({ type: 'undo' });
    expect(opened(host.getSnapshot()).work).toEqual(before);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });
});

it('整片底乐只引用已登记音频，不生成 WAV，拒绝跨作品 ID、图片和非法分段', async () => {
  await withHost(async (host, directory, _config, root) => {
    await host.dispatch({ type: 'create_work', directory, title: '自带配乐' });
    await addVoice(host, '解说', 0, 300_000);
    for (const kind of ['audio', 'image']) {
      const bytes = kind === 'audio' ? wav(1) : Buffer.from('image');
      const path = join(root, kind === 'audio' ? '配乐.wav' : '图.png');
      writeFileSync(path, bytes);
      applyFixture(host, {
        type: 'register_asset',
        asset: {
          id: kind,
          kind,
          ...(kind === 'audio' && { durationTicks: 60_000 }),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          licenseStatus: 'owned',
          location: { kind: 'external', path },
        },
      });
    }
    const before = opened(host.getSnapshot()).work;
    const request = { kind: 'audio_package', summary: '自带配乐' };
    const bgm = { assetId: 'audio' };
    const segment = { ...bgm, startTick: 0, endTick: 120_000 };
    for (const assetId of ['unknown', 'image']) {
      for (const fields of [{ bgm: { assetId } }, { bgmSegments: [{ ...segment, assetId }] }])
        await expect(
          callDirector(host, 'propose_auto_edit', { ...request, ...fields }),
        ).rejects.toThrow('已登记的音频素材');
    }
    await expect(
      callDirector(host, 'propose_auto_edit', { ...request, bgm, bgmSegments: [segment] }),
    ).rejects.toThrow('互斥');
    await expect(
      callDirector(host, 'propose_auto_edit', { ...request, bgmSegments: [segment, segment] }),
    ).rejects.toThrow('重叠');
    expect(cards(host)).toEqual([]);
    await acceptEdit(host, 'propose_auto_edit', {
      ...request,
      bgm: { ...bgm, fadeInTicks: 6_000, fadeOutTicks: 12_000 },
    });
    await acceptEdit(host, 'propose_auto_edit', { ...request, bgm: { ...bgm, loopToEnd: false } });
    const work = opened(host.getSnapshot()).work;
    expect(work.assets).toEqual(before.assets);
    expect(work.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips)).toMatchObject([
      {
        range: { startTick: 0, endTick: 300_000 },
        takes: [{ payload: { assetId: 'audio', playback: { loop: true } } }],
        effects: [{ kind: 'gain', gainDb: 0, fadeInTicks: 6_000, fadeOutTicks: 12_000 }],
      },
      { range: { startTick: 0, endTick: 60_000 }, takes: [{ payload: { assetId: 'audio' } }] },
    ]);
    expect(
      readdirSync(join(directory, 'assets'), { recursive: true, encoding: 'utf8' }).filter((name) =>
        name.endsWith('.wav'),
      ),
    ).toEqual([]);
  });
});

it('自录口播支持新建及绑定候选，原件按指纹复用，拒绝损坏的输入', async () => {
  await withHost(async (host, directory) => {
    const wavBase64 = Buffer.from(wav(1)).toString('base64');
    await expect(
      host.dispatch({ type: 'save_recorded_voice', startTick: 0, wavBase64 }),
    ).rejects.toThrow('请先打开作品');
    await host.dispatch({ type: 'create_work', directory, title: '口播' });
    applyFixture(host, { type: 'remove_track', trackId: 'voice' });
    await host.dispatch({
      type: 'save_recorded_voice',
      startTick: 30_000,
      wavBase64,
      text: ' 录音文本 ',
      autoAlign: true,
    });
    const work = opened(host.getSnapshot()).work;
    const track = work.tracks.find(({ kind }) => kind === 'voice');
    const asset = work.assets[0];
    const clip = track?.clips[0];
    if (!asset || !track || !clip) throw new Error('缺少归档录音');
    expect(asset).toMatchObject({
      licenseStatus: 'owned',
      location: { path: /^assets\/voice-rec-[a-f0-9]{12}\.wav$/u },
    });
    expect(clip).toMatchObject({
      title: '录音文本',
      range: { startTick: 30_000, endTick: 90_000 },
      takes: [{ payload: { text: '录音文本', assetId: asset.id, words: [] } }],
    });
    applyFixture(host, {
      type: 'trim_clip',
      clipId: clip.id,
      range: { startTick: 30_000, endTick: 100_000 },
    });
    await host.dispatch({
      type: 'save_recorded_voice',
      clipId: clip.id,
      startTick: 0,
      wavBase64,
      autoAlign: true,
    });
    expect(opened(host.getSnapshot()).work.assets).toEqual([asset]);
    expect(voice(host, clip.id).takes).toHaveLength(2);
    expect(voice(host, clip.id).range).toEqual(clip.range);
    expect(cards(host)).toEqual([]);

    const manifest = join(directory, 'linetest.json');
    const before = readFileSync(manifest, 'utf8');
    for (const input of ['AA,=', Buffer.from('invalid wave').toString('base64')]) {
      await expect(
        host.dispatch({ type: 'save_recorded_voice', startTick: 0, wavBase64: input }),
      ).rejects.toThrow(/Base64|WAV/u);
    }
    await expect(
      host.dispatch({
        type: 'save_recorded_voice',
        startTick: 0,
        wavBase64: 'A'.repeat(4 * Math.ceil((50 * 1024 * 1024) / 3)),
      }),
    ).rejects.toThrow('50 MiB');
    expect(readFileSync(manifest, 'utf8')).toBe(before);
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: clip.id } });
    await expect(
      host.dispatch({ type: 'save_recorded_voice', clipId: clip.id, startTick: 0, wavBase64 }),
    ).rejects.toThrow('已定稿');
  });
});

it('已配置 ASR 时保存录音后生成转写和静音粗剪待审卡', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      words: [
        { word: '第一句', start: 0.1, end: 0.5 },
        { word: '第二句', start: 1.7, end: 2 },
      ],
    }),
  );
  await withHost(
    async (host, directory) => {
      await host.dispatch({ type: 'create_work', directory, title: '自动口播对齐' });
      await host.dispatch({
        type: 'configure_plugin',
        pluginId: OPENAI_SPEECH_PLUGIN_ID,
        enabled: true,
        settings: { baseUrl: 'https://speech.example.test/v1', apiKey: 'synthetic-asr-key' },
      });
      const bytes = Buffer.from(wav(3));
      narrationPcm(bytes).samples.fill(0, 16_000 * 0.65, 16_000 * 1.65);
      await host.dispatch({
        type: 'save_recorded_voice',
        startTick: 0,
        wavBase64: bytes.toString('base64'),
        autoAlign: true,
      });
      expect(String(fetch.mock.calls[0]?.[0])).toContain('/audio/transcriptions');
      expect(cards(host).map(({ summary, status }) => [summary, status])).toEqual([
        ['对齐口播转写', 'pending'],
        ['去除口播长静音', 'pending'],
      ]);
      const work = opened(host.getSnapshot()).work;
      expect(work.tracks.find(({ kind }) => kind === 'voice')?.clips[0]?.takes).toMatchObject([
        { payload: { text: '自录口播', words: [] } },
      ]);
    },
    { pluginFetch: fetch },
  );
});

it('底乐和录音复用受限的外部登记，短片与已占用音轨保持原样', async () => {
  await withHost(async (host, directory, _config, root) => {
    await host.dispatch({ type: 'create_work', directory, title: '五秒短片' });
    await addVoice(host, '五秒', 0, 300_000);
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '音效',
      sfx: [{ sfxId: 'pop', startTick: 0, trackId: 'audio' }],
    });
    const music = host.previewAudioPreset('bgm', 'minimal_focus').bytes;
    const audio = wav(1);
    for (const [id, bytes] of [
      ['music', music],
      ['recording', audio],
    ] as const) {
      const path = join(root, id + '.wav');
      writeFileSync(path, bytes);
      applyFixture(host, {
        type: 'register_asset',
        asset: {
          id,
          kind: 'audio',
          sha256: createHash('sha256').update(bytes).digest('hex'),
          licenseStatus: 'restricted',
          location: { kind: 'external', path },
        },
      });
    }
    const before = opened(host.getSnapshot()).work;
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '铺底乐',
      bgm: { presetId: 'minimal_focus', trackId: 'audio' },
    });
    await host.dispatch({
      type: 'save_recorded_voice',
      trackId: 'voice',
      startTick: 0,
      wavBase64: Buffer.from(audio).toString('base64'),
    });
    const { work, timeline } = opened(host.getSnapshot());
    expect(work.assets).toEqual(before.assets);
    expect(work.tracks.find(({ id }) => id === 'audio')?.clips).toHaveLength(1);
    expect(work.tracks.find(({ id }) => id === 'voice')?.clips).toHaveLength(1);
    const bgm = work.tracks.find(({ kind, id }) => kind === 'audio' && id !== 'audio');
    expect(bgm?.clips[0]).toMatchObject({
      range: { startTick: 0, endTick: 300_000 },
      takes: [{ payload: { assetId: 'music' } }],
    });
    const recorded = work.tracks.find(({ kind, id }) => kind === 'voice' && id !== 'voice');
    expect(recorded?.clips[0]).toMatchObject({
      range: { startTick: 0, endTick: 60_000 },
      takes: [{ payload: { assetId: 'recording' } }],
    });
    expect(Math.max(...timeline.clips.map(({ range }) => range.endTick))).toBe(300_000);
    expect(
      readdirSync(join(directory, 'assets'), { recursive: true, encoding: 'utf8' }).filter((path) =>
        /voice-rec-|bgm-/u.test(path),
      ),
    ).toEqual([]);
  });
});

it('绑定长录音会顺延下一句，定稿阻挡时归档与清单均不落盘', async () => {
  await withHost(async (host, directory) => {
    await host.dispatch({ type: 'create_work', directory, title: '补录' });
    await addVoice(host, '开头', 0, 60_000);
    await addVoice(host, '后句', 90_000, 150_000);
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: '后句' } });
    const request = {
      type: 'save_recorded_voice',
      clipId: '开头',
      startTick: 0,
      wavBase64: Buffer.from(wav(2)).toString('base64'),
    };
    const before = opened(host.getSnapshot()).work;
    await expect(host.dispatch(request)).rejects.toThrow(/定稿锁.*后句/u);
    expect(opened(host.getSnapshot()).work).toEqual(before);
    expect(
      readdirSync(join(directory, 'assets'), { recursive: true, encoding: 'utf8' }).filter((path) =>
        path.endsWith('.wav'),
      ),
    ).toEqual([]);
    await host.dispatch({ type: 'command', command: { type: 'unlock_clip', clipId: '后句' } });
    await host.dispatch(request);
    expect(voice(host, '开头').range.endTick).toBe(120_000);
    expect(voice(host, '后句').range.startTick).toBe(150_000);
  });
});

it('自录口播只归档标准 PCM，合法附加块及尾部数据被剥离，损坏块拒绝归档', async () => {
  await withHost(async (host, directory) => {
    await host.dispatch({ type: 'create_work', directory, title: '清理录音' });
    const clean = Buffer.from(wav(1));
    const damaged = Buffer.concat([clean, Buffer.from('JUNK\x07\0\0\0x')]);
    const extra = Buffer.concat([clean, Buffer.from('JUNK\x02\0\0\0ok'), Buffer.from('outside')]);
    damaged.writeUInt32LE(damaged.length - 8, 4);
    extra.writeUInt32LE(clean.length + 10 - 8, 4);
    const save = (value: Buffer) =>
      host.dispatch({
        type: 'save_recorded_voice',
        startTick: 0,
        wavBase64: value.toString('base64'),
      });
    await expect(save(damaged)).rejects.toThrow('数据块不完整');
    expect(opened(host.getSnapshot()).work.assets).toEqual([]);
    await save(extra);
    const [asset] = opened(host.getSnapshot()).work.assets;
    if (!asset) throw new Error('缺少录音归档');
    expect(readFileSync(join(directory, asset.location.path))).toEqual(clean);
  });
});

it('切换作品取消正在等待 HTTP 响应的配音，旧作品不会写入缓存或清单', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Promise(() => {}));
  await withHost(
    async (host, directory, _config, root) => {
      await host.dispatch({ type: 'create_work', directory, title: '旧作品' });
      await host.dispatch({ type: 'save_speech_profile', profile: profile() });
      await addVoice(host, '首句', 0, 60_000);
      const manifest = join(directory, 'linetest.json');
      const before = readFileSync(manifest, 'utf8');
      const generation = acceptEdit(host, 'propose_narration', {
        mode: 'synthesize',
        clipIds: ['首句'],
      });
      const cancelled = expect(generation).rejects.toThrow('已取消');
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      const signal = fetch.mock.calls[0]?.[1]?.signal;
      await host.dispatch({ type: 'create_work', directory: join(root, 'next'), title: '新作品' });
      await cancelled;
      expect(signal?.aborted).toBe(true);
      expect(opened(host.getSnapshot()).work.metadata.title).toBe('新作品');
      expect(readFileSync(manifest, 'utf8')).toBe(before);
      expect(readdirSync(join(directory, '.linetest', 'tts-cache'))).toEqual([]);
    },
    { speechGateway: { fetch } },
  );
});
