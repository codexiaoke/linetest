import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SFX_PRESET_CATALOG, SfxPresetIdSchema } from '@linetest/contracts';
import { synthesizeSfxPreset } from '../../speech/audio/sfx-synth.js';
import { wavFileDuration } from '../../../infra/media/wav.js';
import {
  applyFixture,
  acceptEdit,
  currentWork,
  withMediaWork,
  withTemplateWork,
} from '../../../__tests__/fixtures/media-fixtures.js';

// 已发布音频的指纹也用于素材去重，连同 WAV 文件头一起校验。
const legacyHashes: Readonly<Record<string, string>> = {
  pop: 'c80c63795864607eae5dae88f35b7c3370917722020c342a0f33e1a468683b46',
  whoosh: '7fce62681e6ec8617dbd75e703af7c3c69e0fe1d415eec9584e9585ba3580374',
  ding: '0466bc14803d9c7c71491ab9e2d0eb510c96c7217e93203a0f7df99ca6131d9b',
  check: '737f77166cab73073710ff36cff540f00a1bb36476a8bebe75759ac1df2bbb5b',
  type: '483b1f7f52b21906dce21c2e96ac8d3f05d30806591875e5689c092bf08904f2',
  click: '81e2d560f9e7467be7c7203642a1a86dea78fa61421dfa75dd56ca2b0dda75e6',
  swoosh: '60a1d559db3d4034fda2da563372fa7e3eeca564eb46be9584b48b64d598601b',
  stamp: '90919bff34534947260e32c9c1251adec79cc2280c2db504d04caaf5138690dd',
  chime: 'ffdd25f78c456b9a9dff5151f425494b33d2d909ca5345e1fb4307b37dcc5359',
};

it('17 种微音效逐字节确定，48kHz 单声道 PCM16 首尾平滑，时长与元数据一致', () => {
  expect(SFX_PRESET_CATALOG).toHaveLength(17);
  expect(SFX_PRESET_CATALOG.map(({ id }) => id)).toEqual(SfxPresetIdSchema.options);
  expect(
    Object.fromEntries(SFX_PRESET_CATALOG.slice(9).map((m) => [m.id, m.durationTicks])),
  ).toEqual({
    marker: 19_200,
    paper_flip: 16_800,
    impact: 33_000,
    riser: 57_000,
    alert: 25_200,
    glitch: 14_400,
    bubble: 12_000,
    shutter: 10_800,
  });
  const hashes = new Set<string>();
  for (const meta of SFX_PRESET_CATALOG) {
    const first = synthesizeSfxPreset(meta.id);
    const second = synthesizeSfxPreset(meta.id);
    expect(first.sha256).toBe(second.sha256);
    expect(first.wav.equals(second.wav)).toBe(true);
    if (meta.id in legacyHashes) expect(first.sha256).toBe(legacyHashes[meta.id]);
    hashes.add(first.sha256);
    expect(first.wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(first.wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(first.wav.readUInt16LE(20)).toBe(1);
    expect(first.wav.readUInt16LE(22)).toBe(1);
    expect(first.wav.readUInt32LE(24)).toBe(48_000);
    expect(first.wav.readUInt16LE(34)).toBe(16);
    expect(first.durationTicks).toBe(meta.durationTicks);
    expect((first.wav.length - 44) / 2 / 48_000).toBe(meta.durationTicks / 60_000);
    expect(first.wav.readInt16LE(44)).toBe(0);
    expect(first.wav.readInt16LE(first.wav.length - 2)).toBe(0);
    expect(Math.abs(first.wav.readInt16LE(46))).toBeLessThan(32);
    expect(Math.abs(first.wav.readInt16LE(first.wav.length - 4))).toBeLessThan(32);
    // 校验柔和峰值电平，避免转场风声或提示音盖过人声旁白。
    let peak = 0;
    for (let offset = 44; offset + 2 <= first.wav.length; offset += 2) {
      peak = Math.max(peak, Math.abs(first.wav.readInt16LE(offset)) / 32767);
    }
    expect(peak).toBeGreaterThan(0.03);
    expect(peak).toBeLessThanOrEqual(meta.id === 'whoosh' || meta.id === 'swoosh' ? 0.18 : 0.32);
  }
  expect(hashes.size).toBe(17);
});

it('鼠标点击在 80 毫秒内有分开的按下和弹起声，峰值接近敲键声', () => {
  const { wav } = synthesizeSfxPreset('click');
  expect(wav.equals(synthesizeSfxPreset('click').wav)).toBe(true);
  expect(wav.length).toBe(44 + 80 * 48 * 2);
  function peak(bytes: Buffer, fromMs: number, toMs: number) {
    let max = 0;
    for (let i = fromMs * 48; i < toMs * 48; i++)
      max = Math.max(max, Math.abs(bytes.readInt16LE(44 + i * 2)));
    return max;
  }
  const down = peak(wav, 0, 20);
  const up = peak(wav, 50, 80);
  const key = peak(synthesizeSfxPreset('type').wav, 0, 20);
  expect(down / key).toBeGreaterThan(0.7);
  expect(down / key).toBeLessThan(1.3);
  expect(up).toBeGreaterThan(down * 0.4);
  expect(up).toBeLessThan(down);
  expect(peak(wav, 30, 50)).toBeLessThan(up * 0.05);
});

it('音效包装卡自动建音轨归档 WAV、复用同指纹素材、避让冲突并支持撤销重做', async () => {
  await withMediaWork(async (host, directory) => {
    // 首次插入应使用空音轨并归档 WAV。
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '音效',
      sfx: [{ sfxId: 'pop', startTick: 12_000 }],
    });
    const afterFirst = currentWork(host);
    const audioTrack = afterFirst.tracks.find((t) => t.kind === 'audio');
    expect(audioTrack).toBeDefined();
    expect(audioTrack?.clips).toHaveLength(1);
    expect(audioTrack?.clips[0]?.range.startTick).toBe(12_000);
    const asset = afterFirst.assets.find((a) => a.kind === 'audio');
    expect(asset?.location.kind).toBe('archived');
    if (asset?.location.kind === 'archived') {
      const fullPath = join(directory, asset.location.path);
      expect(existsSync(fullPath)).toBe(true);
      expect(Math.abs(wavFileDuration(fullPath) - (asset.durationTicks ?? 0))).toBeLessThanOrEqual(
        5,
      );
    }

    // 同一时间点再次插入相同 pop：复用同一份 WAV 并在新音轨保持指定落点。
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '音效',
      sfx: [{ sfxId: 'pop', startTick: 12_000 }],
    });
    const afterSecond = currentWork(host);
    expect(afterSecond.assets.filter((a) => a.kind === 'audio')).toHaveLength(1);
    const clips = afterSecond.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips);
    expect(clips).toHaveLength(2);
    expect(clips[1]?.range.startTick).toBe(clips[0]?.range.startTick);

    // 导出前预检应无任何错误或授权提醒。
    expect(await host.preflightExport(['16:9'])).toMatchObject({ ok: true, issues: [] });

    // 撤销两次后恢复空音轨，重做恢复首条音效片段。
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')?.clips).toHaveLength(1);
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')?.clips).toEqual([]);
    await host.dispatch({ type: 'redo' });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')?.clips).toHaveLength(1);
    expect(
      readdirSync(join(directory, 'assets'), { recursive: true, encoding: 'utf8' }).filter((f) =>
        f.endsWith('.wav'),
      ),
    ).toHaveLength(1);

    // 移除所有音频轨后再次插入音效，应自动新建音效轨并单步可撤销。
    await host.dispatch({ type: 'undo' });
    const existingAudio = currentWork(host).tracks.find((t) => t.kind === 'audio');
    if (existingAudio) {
      applyFixture(host, { type: 'remove_track', trackId: existingAudio.id });
    }
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')).toBeUndefined();
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '音效',
      sfx: [{ sfxId: 'ding', startTick: 6_000 }],
    });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')?.clips).toHaveLength(1);
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')).toBeUndefined();
  });
});

it('工作台只提供源码读取，不能绕过修改卡写入正式画面', async () => {
  await withTemplateWork(async (host) => {
    await acceptEdit(host, 'propose_scene', {
      kind: 'template',
      summary: '加入舞台',
      templateId: 'canvas_wish_pond_stage',
      startTick: 0,
    });
    const mainTrack = currentWork(host).tracks.find((t) => t.kind === 'main');
    const clip = mainTrack?.clips[0];
    const payload = clip?.takes[0]?.payload;
    if (!clip || payload?.kind !== 'custom_scene') throw new Error('缺少自定义舞台片段');

    const raw = await host.readCustomSceneSource(payload.path);
    expect(raw).toContain('export function renderFrame');

    expect('saveCustomSceneSource' in host).toBe(false);
  });
});
