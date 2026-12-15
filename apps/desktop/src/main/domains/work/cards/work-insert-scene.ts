import { randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  ClipSchema,
  type DesktopRequest,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic } from '../../../infra/atomic-fs.js';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { buildSceneTemplate } from '../../templates/index.js';
import type { WorkEditor } from '../editor/work-editor.js';

/** 在指定轨道上从期望起点顺延寻找可容纳目标时长的非重叠空位。 */
export function nextAvailableStartTick(
  editor: WorkEditor,
  work: WorkDocument,
  trackId: string,
  desired: { startTick: number; durationTicks: number },
): number {
  let startTick = desired.startTick;
  const occupied = editor.domain
    .resolve(work)
    .clips.filter((c) => c.trackId === trackId)
    .sort((a, b) => a.range.startTick - b.range.startTick);
  for (const { range } of occupied) {
    if (startTick + desired.durationTicks <= range.startTick) break;
    startTick = Math.max(startTick, range.endTick);
  }
  return startTick;
}

/** 拖入内置透明包装、原理或舞台模板：原子写入 scenes/ 源码并插入时间轴。 */
export function insertSceneTemplate(
  editor: WorkEditor,
  req: Extract<DesktopRequest, { type: 'insert_scene_template' }>,
) {
  const { repo } = editor;
  const before = repo.work;
  const { meta, code, defaultProps } = buildSceneTemplate(req.templateId);
  const preferredKind = meta.category === 'overlay' ? 'overlay' : 'main';
  const commands: WorkCommand[] = [];
  let targetTrackId: string;
  let startTick = req.startTick;

  if (req.newTrack) {
    const newId = 'track-' + randomUUID().slice(0, 8);
    const kind = 'overlay' as const;
    const count = before.tracks.filter((t) => t.kind === kind).length + 1;
    const lastIdx = before.tracks.map((t) => t.kind).lastIndexOf(kind);
    commands.push({
      type: 'add_track',
      track: { id: newId, kind, title: '叠加 ' + count },
      index: lastIdx >= 0 ? lastIdx + 1 : before.tracks.length,
    });
    targetTrackId = newId;
  } else {
    const track = req.trackId
      ? before.tracks.find((t) => t.id === req.trackId)
      : (before.tracks.find((t) => t.kind === preferredKind) ??
        before.tracks.find((t) => t.kind === 'main'));
    if (!track) throw new Error('找不到目标轨道');
    targetTrackId = track.id;
    startTick = nextAvailableStartTick(editor, before, track.id, {
      startTick,
      durationTicks: meta.durationTicks,
    });
  }

  const id = randomUUID();
  const relativePath = 'scenes/' + meta.id + '-' + id.slice(0, 13) + '.ts';
  const fullPath = workPath(repo.directory, relativePath);
  transpileCustomSceneSource(code, relativePath, meta.runtime);
  const clip = ClipSchema.parse({
    id,
    title: meta.label,
    range: { startTick, endTick: startTick + meta.durationTicks },
    activeTakeId: 'original',
    takes: [
      {
        id: 'original',
        label: meta.label,
        payload: {
          kind: 'custom_scene',
          path: relativePath,
          runtime: meta.runtime,
          templateId: meta.id,
          props: defaultProps,
        },
      },
    ],
  });
  commands.push({ type: 'add_clip', trackId: targetTrackId, clip });
  let created = false;
  try {
    editor.command(commands, () => {
      mkdirSync(dirname(fullPath), { recursive: true });
      createFileAtomic(fullPath, code);
      created = true;
    });
  } catch (error) {
    if (created && repo.work === before) unlinkSync(fullPath);
    throw error;
  }
}
