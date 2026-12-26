import { nodeExecutable } from '../../../__tests__/fixtures/node-executable.js';
import { createHash } from 'node:crypto';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { AppConfigSchema } from '@linetest/contracts';
import {
  ingestAsset,
  ingestGeneratedMedia,
  mediaMime,
  readAssetBytes,
} from '../ingest/asset-ingest.js';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { bundledFfmpegLookup } from '../../../infra/media/ffmpeg-bin.js';
import { coreDomain } from '../../../infra/ports.js';
import { currentWork, tone, withMediaWork } from '../../../__tests__/fixtures/media-fixtures.js';

it('外部图片走选择框，指纹复用同一 ID，登记和落轨共享一次撤销与重做', async () => {
  let file: string | undefined;
  const chooseRequestFiles = vi.fn(async () => (file ? [file] : []));
  await withMediaWork(
    async (host, directory, root) => {
      await host.dispatch({ type: 'import_asset' });
      expect(host.getSnapshot().undoCount).toBe(0);
      file = join(root, '图.PNG');
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQMHAAAAEEAJGibWOuAAAAAElFTkSuQmCC',
        'base64',
      );
      writeFileSync(file, bytes);
      await host.dispatch({ type: 'import_asset', filePath: file, insertAtTick: 300 });
      const work = currentWork(host);
      const asset = work.assets[0];
      if (!asset) throw Error('缺少素材');
      expect(asset).toMatchObject({
        kind: 'image',
        licenseStatus: 'owned',
        sha256: createHash('sha256').update(bytes).digest('hex'),
        location: { kind: 'external', path: file },
      });
      const image = work.tracks.find((t) => t.kind === 'overlay')?.clips[0];
      expect(image).toMatchObject({
        range: { startTick: 300, endTick: 240300 },
        takes: [{ payload: { assetId: asset.id } }],
      });
      expect(await host.readAsset(asset.id)).toEqual({
        mimeType: 'image/png',
        bytes: new Uint8Array(bytes),
      });
      expect(readdirSync(join(directory, 'assets')).sort()).toEqual(['captures', 'generated']);
      const duplicate = join(root, 'duplicate.png');
      writeFileSync(duplicate, bytes);
      file = duplicate;
      await host.dispatch({ type: 'import_asset' });
      expect(host.getSnapshot().undoCount).toBe(1);
      await host.dispatch({ type: 'undo' });
      expect(currentWork(host).assets).toEqual([]);
      await expect(host.readAsset(asset.id)).rejects.toThrow('未登记');
      await host.dispatch({ type: 'redo' });
      expect(currentWork(host)).toEqual(work);
      expect(JSON.parse(readFileSync(join(directory, 'linetest.json'), 'utf8'))).toEqual(work);
      writeFileSync(asset.location.path, '外部文件已更换');
      await expect(host.readAsset(asset.id)).rejects.toThrow('指纹不符');
      expect(chooseRequestFiles).toHaveBeenCalledTimes(2);
      await host.dispatch({
        type: 'import_asset',
        filePath: duplicate,
        insertAtTick: 42,
        trackId: 'main',
      });
      expect(currentWork(host).assets).toMatchObject([
        { id: asset.id, location: { kind: 'external', path: duplicate } },
      ]);
      expect((await host.readAsset(asset.id)).bytes).toEqual(new Uint8Array(bytes));
      expect(
        currentWork(host).tracks.find((t) => t.kind === 'main')?.clips[0]?.takes[0]?.payload,
      ).toMatchObject({ assetId: asset.id });
    },
    { chooseRequestFiles },
  );
});

it.each(['unconfirmed', 'restricted'] as const)(
  '本地素材默认自有，显式标为 %s 后同指纹重导入、重新关联均保留授权和导出提醒',
  async (licenseStatus) => {
    await withMediaWork(async (host, _, root) => {
      const original = join(root, '原声.wav');
      const copy = join(root, '副本.wav');
      writeFileSync(original, tone());
      writeFileSync(copy, tone());
      await host.dispatch({ type: 'import_asset', filePath: original, insertAtTick: 0 });
      const asset = currentWork(host).assets[0];
      if (!asset) throw new Error('缺少测试素材');
      expect(asset.licenseStatus).toBe('owned');
      const warnings = async () =>
        (await host.preflightExport()).issues.filter(
          (issue) => issue.category === 'unconfirmed_license',
        );
      expect(await warnings()).toEqual([]);
      await host.dispatch({
        type: 'command',
        command: { type: 'update_asset', asset: { ...asset, licenseStatus } },
      });
      await host.dispatch({ type: 'import_asset', filePath: copy });
      expect(currentWork(host).assets).toEqual([{ ...asset, licenseStatus }]);
      unlinkSync(original);
      await host.dispatch({ type: 'import_asset', filePath: copy });
      expect(currentWork(host).assets).toMatchObject([
        { id: asset.id, licenseStatus, location: { path: copy } },
      ]);
      expect(await warnings()).toMatchObject([
        {
          severity: 'warning',
          fileNames: ['副本.wav'],
          message: expect.stringContaining(
            licenseStatus === 'unconfirmed' ? '还没标注来源' : '使用受限',
          ),
        },
      ]);
    });
  },
);

it('生成素材未声明来源时仍待确认，已声明的授权按来源登记', async () => {
  await withMediaWork(async (host, directory) => {
    const media = {
      kind: 'image' as const,
      filename: 'generated.png',
      bytes: Buffer.from('image'),
    };
    const first = await ingestGeneratedMedia(directory, currentWork(host), media);
    expect(first.asset.licenseStatus).toBe('unconfirmed');
    const licensed = await ingestGeneratedMedia(directory, currentWork(host), media, {
      origin: { licenseStatus: 'licensed' },
    });
    expect(licensed.asset.licenseStatus).toBe('licensed');
  });
});

it('批量导入跳过缺失、目录和不支持的文件，后面的录音照常入库且不落轨', async () => {
  await withMediaWork(async (host, _, root) => {
    const missing = join(root, '已移走.wav');
    const invalid = join(root, '说明.txt');
    const valid = join(root, '原声.wav');
    writeFileSync(invalid, '文本');
    writeFileSync(valid, tone());
    await host.dispatch({ type: 'import_asset', filePaths: [missing, root, invalid, valid] });
    expect(host.getSnapshot().importNotice).toBe('2 个文件格式不支持，1 个文件无法读取');
    expect(currentWork(host).assets).toMatchObject([{ location: { path: valid } }]);
    expect(currentWork(host).tracks.every((track) => track.clips.length === 0)).toBe(true);
    await host.dispatch({ type: 'import_asset', filePaths: [valid] });
    expect(host.getSnapshot().importNotice).toBeUndefined();
  });
});

it('读取归档资产时拒绝指纹匹配的内部软链接与硬链接', async () => {
  await withMediaWork(async (host, directory) => {
    const path = join(directory, 'assets/voice.wav');
    const copy = join(directory, 'assets/copy.wav');
    const bytes = tone();
    writeFileSync(path, bytes);
    await host.dispatch({ type: 'import_asset', filePath: path });
    const asset = currentWork(host).assets[0];
    if (!asset) throw new Error('缺少归档素材');
    await expect(readAssetBytes(directory, asset)).resolves.toMatchObject({ bytes });
    writeFileSync(copy, bytes);
    for (const makeLink of [fixtureLink, linkSync]) {
      unlinkSync(path);
      makeLink(copy, path);
      await expect(readAssetBytes(directory, asset)).rejects.toThrow(/链接|独立普通文件/);
    }
  });
});

it('作品内 WAV 的 PCM 采样帧精确落音轨，未登记 ID、非法输入、缺失及越界归档均拒绝', async () => {
  await withMediaWork(async (host, directory, root) => {
    const path = join(directory, 'assets/声音.wav');
    const bytes = tone(8001);
    writeFileSync(path, bytes);
    await expect(
      host.dispatch({ type: 'import_asset', filePath: path, insertAtTick: 0, trackId: 'missing' }),
    ).rejects.toThrow('轨道');
    expect(currentWork(host).assets).toEqual([]);
    await host.dispatch({ type: 'import_asset', filePath: path, insertAtTick: 600 });
    const work = currentWork(host),
      asset = work.assets[0];
    if (!asset) throw Error('缺少素材');
    expect(asset).toMatchObject({
      durationTicks: 60008,
      location: { kind: 'archived', path: 'assets/声音.wav' },
    });
    expect(work.tracks.find((t) => t.kind === 'audio')?.clips[0]).toMatchObject({
      range: { startTick: 600, endTick: 60608 },
      takes: [{ payload: { stream: 'audio', assetId: asset.id } }],
    });
    expect(await host.readAsset(asset.id)).toEqual({
      mimeType: 'audio/wav',
      bytes: new Uint8Array(bytes),
    });
    await expect(host.readAsset(path)).rejects.toThrow('未登记');
    await expect(host.readAsset('  ')).rejects.toThrow();
    await expect(host.readAsset({ path })).rejects.toThrow();
    unlinkSync(path);
    await expect(host.readAsset(asset.id)).rejects.toThrow('不存在');
    const outside = join(root, 'outside.wav');
    writeFileSync(outside, bytes);
    fixtureLink(outside, path);
    await expect(host.readAsset(asset.id)).rejects.toThrow('越界');
  });
});

it('无法探测的视频仍以四秒落主轨，素材桥使用对应容器的 MIME', async () => {
  await withMediaWork(async (host, _directory, root) => {
    const path = join(root, 'movie.mov');
    writeFileSync(path, 'synthetic');
    await host.dispatch({ type: 'import_asset', filePath: path, insertAtTick: 0 });
    const work = currentWork(host);
    expect(work.tracks.find((t) => t.kind === 'main')?.clips[0]?.range).toEqual({
      startTick: 0,
      endTick: 240000,
    });
    expect(work.assets[0]?.durationTicks).toBeUndefined();
    for (const [ext, mime] of Object.entries({
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      mp4: 'video/mp4',
      mov: 'video/quicktime',
      webm: 'video/webm',
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      aac: 'audio/aac',
      ogg: 'audio/ogg',
      flac: 'audio/flac',
    }))
      expect(mediaMime('a.' + ext)).toBe(mime);
  });
});

it.each([true, false])('ffprobe 只有许可证合规后才可探测容器，合规=%s', async (allowed) => {
  await withMediaWork(async (host, _directory, root) => {
    const path = join(root, 'input.webm'),
      probe = nodeExecutable(root, 'ffprobe'),
      called = join(root, 'called');
    writeFileSync(path, '合成测试容器');
    writeFileSync(
      probe,
      `#!${process.execPath}
if (process.argv.includes('-version')) console.log('ffprobe version test\\nconfiguration: ${allowed ? '--disable-gpl' : '--enable-gpl'}');
else { require('node:fs').writeFileSync(${JSON.stringify(called)},'ok'); console.log(JSON.stringify({format:{duration:'1.125'},streams:[{codec_type:'video'}]})); }
`,
      { mode: 0o700 },
    );
    vi.stubEnv('PATH', root);
    vi.stubEnv('LINETEST_CONFIG_DIR', join(root, 'config'));
    vi.stubEnv('LINETEST_FFMPEG_PATH', '');
    const resolveSpy = vi.spyOn(bundledFfmpegLookup, 'resolveDirs').mockReturnValue([]);
    try {
      await host.dispatch({ type: 'import_asset', filePath: path, insertAtTick: 0 });
      const work = currentWork(host);
      expect(work.tracks.find((t) => t.kind === 'main')?.clips[0]?.range.endTick).toBe(
        allowed ? 67500 : 240000,
      );
      expect(readdirSync(root).includes('called')).toBe(allowed);
    } finally {
      resolveSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

it('作品目录经符号链接传入时，assets 内素材仍归档为相对路径，目录外素材仍为外部路径', async () => {
  const root = mkdtempSync(join(tmpdir(), 'linetest-asset-symlink-'));
  try {
    const realWorkDir = join(root, 'real-work');
    const assetsDir = join(realWorkDir, 'assets');
    mkdirSync(assetsDir, { recursive: true });
    const symlinkWorkDir = join(root, 'work-link');
    fixtureLink(realWorkDir, symlinkWorkDir, 'dir');

    const work = coreDomain.create('符号链接路径作品', '16:9');
    const insideFile = join(symlinkWorkDir, 'assets', 'hero.png');
    const outsideFile = join(root, 'outside.png');
    writeFileSync(insideFile, Buffer.from('synthetic-inside-png'));
    writeFileSync(outsideFile, Buffer.from('synthetic-outside-png'));

    const insideResult = await ingestAsset(symlinkWorkDir, work, insideFile, {
      type: 'import_asset',
    });
    expect(insideResult.asset.location).toEqual({ kind: 'archived', path: 'assets/hero.png' });
    expect(insideResult.commands).toEqual([{ type: 'register_asset', asset: insideResult.asset }]);
    expect(insideResult.verifiedIdentity).toBeDefined();
    expect(insideResult.verifiedIdentity?.size).toBe(BigInt('synthetic-inside-png'.length));

    const outsideResult = await ingestAsset(symlinkWorkDir, work, outsideFile, {
      type: 'import_asset',
    });
    expect(outsideResult.asset.location).toEqual({
      kind: 'external',
      path: realpathSync.native(outsideFile),
    });
    expect(outsideResult.verifiedIdentity).toBeDefined();
    expect(outsideResult.verifiedIdentity?.size).toBe(BigInt('synthetic-outside-png'.length));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('probeMedia 优先使用已配置 FFmpeg 同目录的 ffprobe，探测器缺失时降级为四秒', async () => {
  await withMediaWork(async (host, _directory, root) => {
    const media = join(root, 'sample.mp4');
    const customDir = join(root, 'custom-bin');
    const bundledDir = join(root, 'bundled-bin');
    const emptyPath = join(root, 'empty-path');
    mkdirSync(customDir, { recursive: true });
    mkdirSync(bundledDir, { recursive: true });
    mkdirSync(emptyPath, { recursive: true });
    writeFileSync(media, '合成测试视频');
    const customFfmpeg = nodeExecutable(customDir, 'ffmpeg');
    writeFileSync(
      customFfmpeg,
      `#!${process.execPath}\nconsole.log("ffmpeg version 9.1\\nconfiguration: --disable-gpl")`,
      {
        mode: 0o755,
      },
    );
    writeFileSync(
      nodeExecutable(customDir, 'ffprobe'),
      `#!${process.execPath}
if (process.argv.includes('-version')) console.log('ffprobe version 9.1\\nconfiguration: --disable-gpl');
else console.log(JSON.stringify({format:{duration:'2.5'},streams:[{codec_type:'video'}]}));
`,
      { mode: 0o755 },
    );
    writeFileSync(
      nodeExecutable(bundledDir, 'ffprobe'),
      `#!${process.execPath}
if (process.argv.includes('-version')) console.log('ffprobe version 9.1\\nconfiguration: --disable-gpl');
else console.log(JSON.stringify({format:{duration:'9.0'},streams:[{codec_type:'video'}]}));
`,
      { mode: 0o755 },
    );

    const configDir = join(root, 'cfg');
    new AppConfigStore(configDir).write(AppConfigSchema.parse({ ffmpegPath: customFfmpeg }));
    vi.stubEnv('LINETEST_CONFIG_DIR', configDir);
    vi.stubEnv('LINETEST_FFMPEG_PATH', '');
    vi.stubEnv('PATH', emptyPath);
    const resolveSpy = vi.spyOn(bundledFfmpegLookup, 'resolveDirs').mockReturnValue([bundledDir]);
    try {
      await host.dispatch({ type: 'import_asset', filePath: media, insertAtTick: 0 });
      expect(currentWork(host).tracks.find((t) => t.kind === 'main')?.clips[0]?.range.endTick).toBe(
        150_000,
      );

      // 清除自定义配置与随包探测器后，缺失探测器时仍降级为默认 4 秒落轨
      const media2 = join(root, 'fallback.mp4');
      writeFileSync(media2, '另一段合成视频');
      new AppConfigStore(configDir).write(AppConfigSchema.parse({}));
      resolveSpy.mockReturnValue([]);
      await host.dispatch({ type: 'import_asset', filePath: media2, insertAtTick: 0 });
      expect(currentWork(host).tracks.find((t) => t.kind === 'main')?.clips[1]?.range.endTick).toBe(
        240_000,
      );
    } finally {
      resolveSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
