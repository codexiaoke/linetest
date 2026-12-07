import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SFX_PRESET_CATALOG } from '@linetest/contracts';
import { synthesizeSfxPreset } from '../sfx-synth.js';
import { wavFileDuration } from '../wav.js';
import { currentWork, withMediaWork } from './media-fixtures.js';

it('全部 8 种内置微音效可确定性合成 48kHz PCM WAV，时长与元数据一致', () => {
  expect(SFX_PRESET_CATALOG).toHaveLength(8);
  for (const meta of SFX_PRESET_CATALOG) {
    const first = synthesizeSfxPreset(meta.id);
    const second = synthesizeSfxPreset(meta.id);
    expect(first.sha256).toBe(second.sha256);
    expect(first.wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(first.wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(first.wav.readUInt32LE(24)).toBe(48_000);
    expect(first.wav.readUInt16LE(34)).toBe(16);
    expect(first.durationTicks).toBe(meta.durationTicks);
    // 校验柔和峰值电平，避免转场风声或提示音盖过人声旁白。
    let peak = 0;
    for (let offset = 44; offset + 2 <= first.wav.length; offset += 2) {
      peak = Math.max(peak, Math.abs(first.wav.readInt16LE(offset)) / 32767);
    }
    expect(peak).toBeGreaterThan(0.03);
    expect(peak).toBeLessThanOrEqual(meta.id === 'whoosh' || meta.id === 'swoosh' ? 0.18 : 0.32);
  }
});

it('insert_sfx 自动建音轨归档 WAV、复用同指纹素材、避让冲突并支持撤销重做', async () => {
  await withMediaWork(async (host, directory) => {
    // 初始作品无音轨，首次插入应自动建音效轨并归档 WAV。
    await host.dispatch({ type: 'insert_sfx', sfxId: 'pop', startTick: 12_000 });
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

    // 同一时间点再次插入相同 pop：复用同一份 WAV 资产并自动顺延到后一段空位。
    await host.dispatch({ type: 'insert_sfx', sfxId: 'pop', startTick: 12_000 });
    const afterSecond = currentWork(host);
    expect(afterSecond.assets.filter((a) => a.kind === 'audio')).toHaveLength(1);
    const clips = afterSecond.tracks.find((t) => t.kind === 'audio')?.clips ?? [];
    expect(clips).toHaveLength(2);
    expect(clips[1]?.range.startTick).toBe(clips[0]?.range.endTick);

    // 导出前预检应无任何错误或授权提醒。
    expect(await host.preflightExport(['16:9'])).toMatchObject({ ok: true, issues: [] });

    // 撤销两次后恢复空音轨，重做恢复首条音效片段。
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')?.clips).toHaveLength(1);
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')?.clips).toEqual([]);
    await host.dispatch({ type: 'redo' });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')?.clips).toHaveLength(1);
    expect(readdirSync(join(directory, 'assets')).filter((f) => f.endsWith('.wav'))).toHaveLength(
      1,
    );

    // 移除所有音频轨后再次插入音效，应自动新建音效轨并单步可撤销。
    await host.dispatch({ type: 'undo' });
    const existingAudio = currentWork(host).tracks.find((t) => t.kind === 'audio');
    if (existingAudio) {
      await host.dispatch({
        type: 'command',
        command: { type: 'remove_track', trackId: existingAudio.id },
      });
    }
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')).toBeUndefined();
    await host.dispatch({ type: 'insert_sfx', sfxId: 'ding', startTick: 6_000 });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')?.clips).toHaveLength(1);
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host).tracks.find((t) => t.kind === 'audio')).toBeUndefined();
  });
});
