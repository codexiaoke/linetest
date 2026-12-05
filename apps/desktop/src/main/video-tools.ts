import { existsSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import {
  EditProposalSchema,
  VideoToolSchemas,
  type VideoToolName,
  type ClipPayload,
} from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import type { FrameInspectorPort } from './ports.js';
import type { JobQueue } from './job-queue.js';
import type { WorkEditor } from './work-editor.js';

/** ACP 工具只通过本作品的读取和提案入口，所有协议入参及出参在 socket 两端独立校验。 */
export async function videoTool(
  editor: WorkEditor,
  queue: JobQueue,
  inspector: FrameInspectorPort,
  name: VideoToolName,
  input: unknown,
  request: AbortSignal,
) {
  request.throwIfAborted();
  const work = editor.repo.work;
  function propose(summary: string, commands: unknown[]) {
    return { card: editor.propose(EditProposalSchema.parse({ summary, commands })) };
  }
  function take(
    p: { summary: string; clipId: string; takeId: string; label: string },
    payload: ClipPayload,
  ) {
    // 提案同时挂载新候选并切换为采用态，保证试看和接受立即可见，旧候选仍保留在片段中供对比回退。
    return propose(p.summary, [
      { type: 'add_take', clipId: p.clipId, take: { id: p.takeId, label: p.label, payload } },
      { type: 'switch_take', clipId: p.clipId, takeId: p.takeId },
    ]);
  }
  switch (name) {
    case 'get_work_outline': {
      const resolved = new Map(editor.domain.resolve(work).clips.map((c) => [c.clipId, c.range]));
      return {
        workId: work.metadata.id,
        title: work.metadata.title,
        tracks: work.tracks.map((t) => ({
          id: t.id,
          kind: t.kind,
          title: t.title,
          clips: t.clips.map((c) => ({
            id: c.id,
            title: c.title,
            range: resolved.get(c.id) ?? c.range,
            locked: c.locks.locked,
          })),
        })),
      };
    }
    case 'inspect_clip': {
      const { clipId } = VideoToolSchemas.inspect_clip.input.parse(input);
      const clip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
      if (!clip) throw new Error('片段不存在');
      const active = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
      const asset =
        active?.kind === 'media' ? work.assets.find((a) => a.id === active.assetId) : undefined;
      let clicks: unknown = [];
      if (
        asset?.location.kind === 'archived' &&
        asset.location.path.startsWith('assets/captures/')
      ) {
        const path = asset.location.path;
        const file = workPath(
          editor.repo.directory,
          path.slice(0, path.length - extname(path).length) + '.events.json',
        );
        if (existsSync(file)) {
          const events: unknown = JSON.parse(readFileSync(file, 'utf8'));
          clicks = Array.isArray(events)
            ? events
            : events && typeof events === 'object'
              ? Reflect.get(events, 'clicks')
              : undefined;
        }
      }
      return VideoToolSchemas.inspect_clip.output.parse({ clip, clicks });
    }
    case 'query_provenance':
      return editor.repo.index.queryProvenance(VideoToolSchemas[name].input.parse(input));
    case 'inspect_frames': {
      const args = VideoToolSchemas[name].input.parse(input);
      const job = queue.enqueue({ kind: 'inspect_frames', title: '抽取指定帧' }, async (signal) =>
        VideoToolSchemas[name].output.parse(
          await inspector.inspect(work, args, signal, editor.repo.directory),
        ),
      );
      // 断线时撤出排队任务，运行中的离屏检查沿同一个队列取消入口释放资源。
      const cancel = () => queue.cancel(job.id);
      request.addEventListener('abort', cancel, { once: true });
      try {
        if (request.aborted) cancel();
        return await job.result;
      } finally {
        request.removeEventListener('abort', cancel);
      }
    }
    case 'propose_timeline_edit':
      return { card: editor.propose(VideoToolSchemas[name].input.parse(input)) };
    case 'propose_effect': {
      const { summary, edit } = VideoToolSchemas[name].input.parse(input);
      return propose(summary, [
        edit.kind === 'effect'
          ? { type: 'add_effect', clipId: edit.clipId, effect: edit.effect }
          : { type: 'add_transition', transition: edit.transition },
      ]);
    }
    case 'propose_primitive_scene': {
      const p = VideoToolSchemas[name].input.parse(input);
      return take(p, p.scene);
    }
    case 'propose_narration': {
      const p = VideoToolSchemas[name].input.parse(input);
      return take(p, p.narration);
    }
  }
}
