import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SFX_PRESET_CATALOG } from '@linetest/contracts';
import { synthesizeSfxPreset } from '../sfx-synth.js';
import { wavFileDuration } from '../wav.js';
import { acceptEdit, currentWork, withMediaWork, withTemplateWork } from './media-fixtures.js';

it('全部 9 种内置微音效可确定性合成 48kHz PCM WAV，时长与元数据一致', () => {
  expect(SFX_PRESET_CATALOG).toHaveLength(9);
  for (const meta of SFX_PRESET_CATALOG) {
    const first = synthesizeSfxPreset(meta.id);
    const second = synthesizeSfxPreset(meta.id);
    expect(first.sha256).toBe(second.sha256);
    expect(first.wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(first.wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(first.wav.readUInt32LE(24)).toBe(48_000);
    expect(first.wav.readUInt16LE(34)).toBe(16);
    expect(first.durationTicks).toBe(meta.durationTicks);
    expect((first.wav.length - 44) / 2 / 48_000).toBe(meta.durationTicks / 60_000);
    // 校验柔和峰值电平，避免转场风声或提示音盖过人声旁白。
    let peak = 0;
    for (let offset = 44; offset + 2 <= first.wav.length; offset += 2) {
      peak = Math.max(peak, Math.abs(first.wav.readInt16LE(offset)) / 32767);
    }
    expect(peak).toBeGreaterThan(0.03);
    expect(peak).toBeLessThanOrEqual(meta.id === 'whoosh' || meta.id === 'swoosh' ? 0.18 : 0.32);
  }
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
      await host.dispatch({
        type: 'command',
        command: { type: 'remove_track', trackId: existingAudio.id },
      });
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

it('readCustomSceneSource 与 saveCustomSceneSource 读写原始源码并拦阻非法语法和定稿锁定', async () => {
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

    const updated = '// 用户手动微调\nexport function renderFrame(ctx) { ctx.clear("#101020"); }\n';
    await host.saveCustomSceneSource(payload.path, updated);
    expect(await host.readCustomSceneSource(payload.path)).toBe(updated);

    // 缺少 renderFrame 入口时应拒绝保存并保留原文件内容。
    await expect(host.saveCustomSceneSource(payload.path, 'const x = 1;')).rejects.toThrow();
    expect(await host.readCustomSceneSource(payload.path)).toBe(updated);

    // 片段定稿锁定后禁止改写源码。
    await host.dispatch({
      type: 'command',
      command: { type: 'lock_clip', clipId: clip.id },
    });
    await expect(host.saveCustomSceneSource(payload.path, updated)).rejects.toThrow('已定稿锁定');
  });
});
