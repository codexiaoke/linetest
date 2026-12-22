import { nodeExecutable } from '../../../__tests__/fixtures/node-executable.js';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { ClipSchema, WorkDocumentSchema, type ExportPreset } from '@linetest/contracts';
import type { OffscreenControls } from '../../../../offscreen/protocol.js';
import { coreDomain } from '../../../infra/ports.js';
import type { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { exportWorkToMp4, type ExportWorkToMp4Options } from '../media-exporter.js';
import type { FrameRasterizer } from '../offscreen-renderer.js';

export const banner = 'ffmpeg version 8\nconfiguration: --enable-shared --disable-gpl';

export const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQMHAAAAEEAJGibWOuAAAAAElFTkSuQmCC',
  'base64',
);

export const preset: ExportPreset = {
  aspectRatio: '16:9',
  widthPx: 320,
  heightPx: 180,
  fps: { numerator: 24000, denominator: 1001 },
  format: 'mp4',
};

export const staticScene = {
  kind: 'primitive_scene',
  objects: [{ kind: 'callout_card', id: 'note', title: '停顿', body: '本帧保持' }],
  actions: [],
};

export function createTempTracker(prefix = 'lt-export-') {
  const roots: string[] = [];
  return {
    temporary() {
      const root = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
      roots.push(root);
      return root;
    },
    cleanup() {
      for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    },
  };
}

export function clip(
  id: string,
  payload: unknown,
  startTick: number,
  endTick: number,
  overrides = {},
) {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick },
    takes: [{ id: 'a', label: 'A', payload }],
    activeTakeId: 'a',
    ...overrides,
  });
}

export function fakeFfmpeg(root: string, waitForCancel: boolean): string {
  const executable = nodeExecutable(root, 'ffmpeg');
  writeFileSync(
    executable,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const png = Buffer.from(${JSON.stringify(png.toString('base64'))}, 'base64');
if (args[0] === '-version') {
  fs.writeFileSync(${JSON.stringify(join(root, 'version'))}, 'checked');
  console.log(${JSON.stringify(banner)});
} else if (args.includes('lavfi')) {
  process.exitCode = 1;
} else if (args.some(arg => arg.includes('ebur128=peak=true'))) {
  fs.appendFileSync(${JSON.stringify(join(root, 'measure'))}, JSON.stringify(args)+'\\n');
  console.error('Summary: I: -24.0 LUFS Peak: -14.0 dBFS');
} else if (args.includes('image2pipe') && args.at(-1) === '-') {
  // 模拟离屏视频抽帧：按请求的帧数连续输出合法 PNG 字节流。
  const framesArg = args.indexOf('-frames:v');
  const count = framesArg >= 0 ? Math.max(1, Number(args[framesArg + 1])) : 1;
  process.stdout.write(Buffer.concat(Array.from({ length: count }, () => png)));
} else {
  const temp = args.at(-1);
  fs.writeFileSync(temp, 'partial');
  fs.writeFileSync(${JSON.stringify(join(root, 'pid'))}, String(process.pid));
  process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(join(root, 'stopped'))}, 'terminated'); process.exit(0); });
  const chunks = [];
  process.stdin.on('data', chunk => chunks.push(chunk));
  process.stdin.on('end', () => {
    if (${waitForCancel}) { setInterval(() => {}, 1000); return; }
    const bytes = Buffer.concat(chunks);
    const frames = bytes.length / png.length;
    for (let i = 0; i < bytes.length; i += png.length) {
      if (!bytes.subarray(i, i + png.length).equals(png)) process.exit(2);
    }
    fs.writeFileSync(temp, JSON.stringify({ frames, args }));
  });
}
`,
    { mode: 0o700 },
  );
  return executable;
}

export function makeWork(directory: string): void {
  mkdirSync(join(directory, 'assets'), { recursive: true });
  writeFileSync(join(directory, 'assets/tone.wav'), 'synthetic');
  const work = coreDomain.create('../讲解', '16:9');
  work.assets.push({
    id: 'tone',
    sha256: '1'.repeat(64),
    kind: 'audio',
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/tone.wav' },
  });
  work.tracks = [
    {
      id: 'main',
      title: '画面',
      kind: 'main',
      clips: [
        clip('still', staticScene, 0, 10010, {
          cues: [{ id: 'hit', label: '开始', atTick: 5005 }],
        }),
      ],
    },
    {
      id: 'voice',
      title: '旁白',
      kind: 'voice',
      clips: [
        clip('voice', { kind: 'narration', text: '入场', words: [], assetId: 'tone' }, 0, 5005, {
          anchor: { targetClipId: 'still', cueId: 'hit', offsetTicks: 0 },
          effects: [
            { kind: 'gain', id: 'gain', gainDb: -6, range: { startTick: 0, endTick: 2503 } },
          ],
        }),
      ],
    },
  ];
  work.tracks.push({
    id: 'music',
    kind: 'audio',
    title: '背景音乐',
    clips: [clip('music', { kind: 'media', stream: 'audio', assetId: 'tone' }, 0, 10010)],
  });
  writeFileSync(join(directory, 'linetest.json'), JSON.stringify(WorkDocumentSchema.parse(work)));
}

export function webCodecsRasterizer(transparentFrame?: number) {
  const capture = vi.fn<(html: string) => Promise<Buffer>>(async () => png);
  const dispatch = vi.fn<(method: keyof OffscreenControls, ...args: unknown[]) => Promise<unknown>>(
    async (method, frameIndex) => {
      if (
        method === 'renderSurfaceFrame' ||
        (method === 'addSurfaceVideoFrame' && frameIndex === transparentFrame)
      ) {
        return `data:image/png;base64,${png.toString('base64')}`;
      }
      if (method === 'finishMp4') return 3;
      if (method === 'readMp4Chunk') return Buffer.from('mp4').toString('base64');
    },
  );
  const rasterizer = () => ({
    capture,
    callPage: dispatch as NonNullable<FrameRasterizer['callPage']>,
    dispose: vi.fn(),
  });
  return { capture, dispatch, rasterizer };
}

export function externalVideo(root: string, source: string, proxy: Buffer) {
  const work = coreDomain.create('外部视频', '16:9');
  const sourceSha256 = createHash('sha256').update(readFileSync(source)).digest('hex');
  work.assets.push({
    id: 'footage',
    kind: 'video',
    sha256: sourceSha256,
    licenseStatus: 'owned',
    location: { kind: 'external', path: source },
  });
  work.tracks[0]?.clips.push(
    clip('shot', { kind: 'media', assetId: 'footage' }, 0, 120000, { title: '海边' }),
  );
  const dir = join(root, '.linetest/proxies');
  mkdirSync(dir, { recursive: true });
  const stem = join(dir, sourceSha256.slice(0, 16));
  const path = stem + '.720p.mp4';
  writeFileSync(path, proxy);
  const index = {
    version: 2,
    sourceSha256,
    sourceWidthPx: 96,
    sourceHeightPx: 64,
    ticksPerSecond: 60000,
    sourceFrameTicks: Array.from({ length: 20 }, (_, i) => 3000 + i * 6000),
    proxySha256: createHash('sha256').update(proxy).digest('hex'),
    proxySizeBytes: proxy.length,
  };
  writeFileSync(stem + '.index.json', JSON.stringify(index));
  return { work, root, path, index };
}

type HostExportWork = NonNullable<
  NonNullable<ConstructorParameters<typeof WorkbenchHostController>[0]>['exportWork']
>;

/** 为宿主导出回调注入测试覆盖项（如模拟 FFmpeg、光栅化器与进度观察）。 */
export function adaptHostExportWork(
  overrides: Partial<Omit<ExportWorkToMp4Options, 'signal' | 'outputPath'>> & {
    onProgress?: (fraction: number) => void;
  },
): HostExportWork {
  return (work, dir, targetPreset, extra) =>
    exportWorkToMp4(work, dir, targetPreset, {
      ...extra,
      ...overrides,
      progress: (fraction) => {
        overrides.onProgress?.(fraction);
        extra.progress?.(fraction);
      },
    });
}
