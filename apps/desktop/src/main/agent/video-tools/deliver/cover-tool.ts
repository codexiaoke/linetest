import { type VideoToolInput, type AspectRatio, type WorkDocument } from '@linetest/contracts';
import {
  secToTicks,
  ticksToSec,
  chooseOverlayPlacement,
  planPortraitReflow,
  tickToFrameFloor,
  timelineDuration,
  type OverlaySample,
} from '@linetest/core';
import { prepareCoverTitle } from '@linetest/scene-runtime';
import {
  compositionAudit,
  compositionSnapshot,
  coverCandidates,
} from '../../../domains/media/index.js';
import { findVerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { prepareOffscreenFrames, withRasterizer } from '../../../domains/export/index.js';
import { writePublishFile } from './publish-tools.js';
import { awaitToolJob, type ToolContext } from '../tool-context.js';

/** 只在本次离屏求值的内存副本上补缺省竖屏摆放，尊重已有重排和定稿锁。 */
function coverWork(work: WorkDocument, ratio: AspectRatio) {
  if (ratio !== '9:16' || work.aspectRatio !== '16:9') return work;
  const ids = work.tracks.flatMap((t) =>
    t.clips.filter((c) => !c.aspectOverrides['9:16']).map((c) => c.id),
  );
  const { commands } = planPortraitReflow(work, { clipIds: ids });
  const transforms = new Map(
    commands.flatMap((c) => (c.type === 'set_transform' ? [[c.clipId, c.transform] as const] : [])),
  );
  const tracks = work.tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip) => {
      const transform = transforms.get(clip.id);
      return transform
        ? { ...clip, aspectOverrides: { ...clip.aspectOverrides, '9:16': transform } }
        : clip;
    }),
  }));
  return { ...work, tracks };
}

/** 省略时刻只查候选。出图与成片共用素材校验、离屏渲染及取消机制，全部画幅完成后再发布。 */
export async function exportCoverTool(ctx: ToolContext, input: VideoToolInput<'export_work'>) {
  const { work, editor, services } = ctx;
  const { atSec, title, subtitle, aspectRatios = [work.aspectRatio] } = input;
  if (input.outputPath) throw new Error('封面自动保存到作品 exports 目录，不支持指定输出路径');
  const atTick = atSec === undefined ? undefined : secToTicks(atSec);
  if (atTick === undefined)
    return {
      candidates: coverCandidates(work, services.analysis).map(({ atTick, reason }) => ({
        atSec: ticksToSec(atTick),
        reason,
      })),
    };
  if (!title) throw new Error('出图时请填写封面标题');
  if (atTick >= timelineDuration(editor.domain.resolve(work)))
    throw new Error('封面时刻超出作品时长');
  const index = tickToFrameFloor(atTick, work.fps);
  const sources = compositionSnapshot(work, services.analysis);
  const { directory } = editor.repo;
  const job = ctx.queue.enqueue({ kind: 'inspect_frames', title: '导出封面' }, async (signal) => {
    const ffmpeg = await findVerifiedFfmpeg(services.ffmpegPath, signal);
    const outputs = [];
    for (const aspectRatio of aspectRatios) {
      const portrait = aspectRatio === '9:16';
      const viewport = {
        aspectRatio,
        widthPx: portrait ? 1080 : 1920,
        heightPx: portrait ? 1920 : 1080,
      };
      const scenes = await prepareOffscreenFrames(coverWork(work, aspectRatio), viewport, signal, {
        directory,
        allowExternal: true,
        ffmpeg,
      });
      const png = await withRasterizer(viewport, signal, async (rasterizer) => {
        const { frame, html } = await scenes.at(index, 'export', rasterizer.callPage);
        const template = prepareCoverTitle(frame, title, subtitle);
        let targets: OverlaySample['targets'] = [];
        compositionAudit(scenes.prepared, sources).inspect(frame, {
          compositionOnly: true,
          measureTargets: (visible) => {
            targets = visible;
          },
        });
        const choices = template.placements.map(({ placement, box }) => ({
          placement,
          samples: [{ box, targets }],
        }));
        const placement = chooseOverlayPlacement(aspectRatio, '0-0', choices) ?? '0-0';
        return rasterizer.capture(template.render(html, placement));
      });
      outputs.push({ png, aspectRatio });
    }
    signal.throwIfAborted();
    const outputPaths = outputs.map(({ png, aspectRatio }) =>
      writePublishFile({
        directory,
        title: work.metadata.title,
        suffix: '封面-' + aspectRatio.replace(':', 'x'),
        extension: 'png',
        content: png,
      }),
    );
    return { outputPaths };
  });
  return awaitToolJob(ctx, job);
}
