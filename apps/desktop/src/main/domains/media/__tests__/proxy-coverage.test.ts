import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it, expect } from 'vitest';
import { ensureVideoProxy, readReadyVideoProxy } from '../ingest/proxy-manager.js';
import { ingestAsset } from '../ingest/asset-ingest.js';
import { withMediaWork, currentWork } from '../../../__tests__/fixtures/media-fixtures.js';
import { testFfmpeg } from '../../../__tests__/fixtures/asset-analysis-fixtures.js';

it.skipIf(!testFfmpeg || process.platform !== 'darwin')(
  '真实 AV1 与 H.264 截断不发布，正常变帧率、开头空帧和较长音轨均可用',
  async () => {
    const ffmpeg = testFfmpeg;
    if (!ffmpeg) return;
    await withMediaWork(async (host, directory, root) => {
      const run = (...args: string[]) => execFileSync(ffmpeg, ['-nostdin', '-v', 'error', ...args]);
      const av1 = fileURLToPath(
        new URL('../../../__tests__/electron/av1-black-white.ivf', import.meta.url),
      );
      for (const codec of ['av1', 'h264']) {
        const file = join(root, codec + '.mp4');
        if (codec === 'av1') run('-i', av1, '-c:v', 'copy', '-movflags', '+faststart', file);
        else
          run(
            '-f',
            'lavfi',
            '-i',
            'testsrc2=s=320x180:r=30:d=2',
            '-c:v',
            'h264_videotoolbox',
            '-allow_sw',
            '1',
            '-movflags',
            '+faststart',
            file,
          );
        const bytes = readFileSync(file);
        writeFileSync(file, bytes.subarray(0, Math.floor(bytes.length * 0.7)));
        const { asset } = await ingestAsset(directory, currentWork(host), file, {
          type: 'import_asset',
        });
        const result = await ensureVideoProxy(directory, asset, { ffmpegPath: testFfmpeg });
        expect
          .soft(result)
          .toMatchObject({ status: 'failed', reason: expect.stringMatching(/解码|时长|损坏/) });
        expect.soft(readReadyVideoProxy(directory, asset)).toBeUndefined();
      }
      const valid = join(root, 'delayed.mp4');
      run(
        '-itsoffset',
        '0.5',
        '-f',
        'lavfi',
        '-i',
        'color=black:s=160x120:r=30:d=2',
        '-f',
        'lavfi',
        '-i',
        'sine=duration=4',
        '-vf',
        "select='if(lt(n,20),1,not(mod(n,3)))'",
        '-fps_mode',
        'vfr',
        '-c:v',
        'h264_videotoolbox',
        '-allow_sw',
        '1',
        '-c:a',
        'aac',
        valid,
      );
      const { asset } = await ingestAsset(directory, currentWork(host), valid, {
        type: 'import_asset',
      });
      const result = await ensureVideoProxy(directory, asset, { ffmpegPath: testFfmpeg });
      expect(result.status).toBe('ready');
      if (result.status === 'ready') {
        const ticks = result.index.sourceFrameTicks;
        expect(ticks[0]).toBeGreaterThan(0);
        expect(new Set(ticks.slice(1).map((v, i) => v - (ticks[i] ?? 0))).size).toBeGreaterThan(1);
        expect(readReadyVideoProxy(directory, asset)).toBeDefined();
      }
    });
  },
);
