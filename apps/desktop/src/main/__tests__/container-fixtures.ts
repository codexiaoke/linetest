import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ClipSchema,
  SceneBranches,
  isContainerTemplateId,
  type ContainerTemplateId,
  type NewsProductOverlayId,
} from '@linetest/contracts';
import { JobQueue } from '../job-queue.js';
import { coreDomain, unavailableFrames } from '../ports.js';
import { sha256 } from '../scene-files.js';
import { SessionLog } from '../session-log.js';
import { videoTool } from '../video-tools.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';

/** 同一组主画、叠加轨图片兼供提案测试和真实像素测试，素材全部留在临时作品。 */
export function containerFixture(
  directory: string,
  images: Buffer[],
  inspector: Parameters<typeof videoTool>[2] = {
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
    async propose(templateId: ContainerTemplateId | NewsProductOverlayId, options: object = {}) {
      return SceneBranches.template.output.parse(
        await videoTool(
          editor,
          queue,
          inspector,
          'propose_scene',
          {
            kind: 'template',
            templateId,
            summary: '添加包装',
            ...(isContainerTemplateId(templateId)
              ? { media }
              : { trackId: 'overlay', startTick: 0, durationTicks: 60000 }),
            ...options,
          },
          signal,
        ),
      );
    },
    close() {
      queue.close();
      repo.close();
    },
  };
}
