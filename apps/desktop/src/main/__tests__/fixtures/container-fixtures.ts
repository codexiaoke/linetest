import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  VideoToolSchemas,
  ClipSchema,
  type VideoToolInput,
  type ContainerTemplateId,
  type NewsProductOverlayId,
} from '@linetest/contracts';
import type { containerLayout } from '@linetest/scene-runtime';
import { JobQueue } from '../../infra/job-queue.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import { sha256 } from '../../infra/media/scene-files.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

// 测试素材先按双画幅槽位摆好，叠加模板只负责绘制外框。
function positionMedia(editor: WorkEditor, layout: ReturnType<typeof containerLayout>) {
  editor.command(
    (['16:9', '9:16'] as const).flatMap((aspectRatio) =>
      layout[aspectRatio].map((rect, i) => ({
        type: 'set_transform' as const,
        clipId: 'shot' + i,
        aspectRatio,
        transform: {
          ...rect,
          fit: 'cover' as const,
          rotationDegrees: 0,
          opacity: 1,
          blendMode: 'normal' as const,
        },
      })),
    ),
  );
}

/** 同一组主画、叠加轨图片兼供提案测试和真实像素测试，素材全部留在临时作品。 */
export function containerFixture(
  directory: string,
  images: Buffer[],
  inspector: Parameters<typeof videoTool>[0]['frames'] = {
    ...unavailableFrames,
    async smokeRenderSurface() {},
  },
) {
  const initial = coreDomain.create('样机', '16:9');
  const media = images.map((image, i) => {
    const clipId = 'shot' + i;
    const path = 'assets/' + clipId + '.png';
    initial.assets.push({
      id: clipId,
      kind: 'image',
      location: { kind: 'archived', path },
      sha256: sha256(image),
      licenseStatus: 'owned',
    });
    initial.tracks[i]?.clips.push(
      ClipSchema.parse({
        id: clipId,
        title: '风景' + i,
        range: { startTick: 0, endTick: 60000 },
        activeTakeId: 'a',
        takes: [{ id: 'a', label: '画面', payload: { kind: 'media', assetId: clipId } }],
      }),
    );
    return { clipId };
  });
  const repo = WorkRepository.create(directory, initial);
  images.forEach((image, i) => writeFileSync(join(directory, 'assets/shot' + i + '.png'), image));
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const queue = new JobQueue();
  const signal = new AbortController().signal;
  return {
    repo,
    editor,
    media,
    signal,
    positionMedia(layout: ReturnType<typeof containerLayout>) {
      positionMedia(editor, layout);
    },
    async propose(
      templateId: ContainerTemplateId | NewsProductOverlayId,
      options: Partial<VideoToolInput<'write_scene'>> = {},
    ) {
      return VideoToolSchemas.write_scene.output.parse(
        await videoTool({
          editor,
          queue,
          frames: inspector,
          name: 'write_scene',
          input: {
            templateId,
            summary: '添加包装',
            track: 'overlay',
            atSec: 0,
            durationSec: 1,
            ...options,
          },
          request: signal,
        }),
      );
    },
    close() {
      queue.close();
      repo.close();
    },
  };
}
