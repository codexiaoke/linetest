import {
  ProposedCommandSchema,
  TICKS_PER_SECOND,
  WorkDocumentSchema,
  type ProposedCommand,
  type Take,
  type WorkDocument,
} from '@linetest/contracts';
import { executeWorkCommand, planNarrationRetime, resolveTimeline } from '../src/index.js';
import { clip, primitive, track, work } from './fixtures.js';

export const sec = (seconds: number) => Math.round(seconds * TICKS_PER_SECOND);

export const shot = (id: string, startTick: number, endTick = startTick + 100) => ({
  ...clip(id, startTick, primitive),
  range: { startTick, endTick },
  cues: [{ id: 'cue', label: '参考点', atTick: 0 }],
});

export const trim = (clipId: string, startTick: number, endTick: number) =>
  ({ type: 'trim_clip', clipId, range: { startTick, endTick } }) as const;

export const move = (clipId: string, trackId: string, startTick: number) =>
  ({ type: 'move_clip', clipId, trackId, startTick }) as const;

export function byStartTick(a: { range: { startTick: number } }, b: typeof a) {
  return a.range.startTick - b.range.startTick;
}

export function visualRanges(doc: WorkDocument) {
  const mainTracks = new Set(doc.tracks.filter(({ kind }) => kind === 'main').map(({ id }) => id));
  const visuals = resolveTimeline(doc).clips.filter(({ trackId }) => mainTracks.has(trackId));
  for (const trackId of mainTracks) {
    let previousEndTick = 0;
    for (const { range } of visuals.filter((item) => item.trackId === trackId).sort(byStartTick)) {
      if (range.startTick < previousEndTick) {
        throw new Error(`主画轨 ${trackId} 出现重叠：${range.startTick} < ${previousEndTick}`);
      }
      previousEndTick = range.endTick;
    }
  }
  return Object.fromEntries(
    visuals.map(({ clipId, range }) => [clipId, [range.startTick, range.endTick]]),
  );
}

export function allRanges(doc: WorkDocument) {
  return Object.fromEntries(
    resolveTimeline(doc).clips.map(({ clipId, range }) => [
      clipId,
      [range.startTick, range.endTick],
    ]),
  );
}

export function executeCommands(doc: WorkDocument, commands: readonly ProposedCommand[]) {
  return commands.reduce((draft, command) => {
    const next = executeWorkCommand(draft, ProposedCommandSchema.parse(command), {
      source: 'agent',
    });
    visualRanges(next);
    return next;
  }, doc);
}

export const voice = (id: string, startTick: number, endTick: number) => ({
  ...clip(id, startTick),
  activeTakeId: 'take-1',
  range: { startTick, endTick },
  takes: [
    {
      id: 'take-1',
      label: '占位',
      payload: {
        kind: 'narration' as const,
        text: '测试台词',
        words: [
          {
            id: `${id}-word`,
            text: '测试台词',
            startTick: 0,
            endTick: Math.max(1, endTick - startTick),
          },
        ],
      },
    },
  ],
});

export function applyVoiceRipple(
  doc: WorkDocument,
  durations: readonly (readonly [string, number])[],
): { voiced: WorkDocument; audioEdits: ProposedCommand[] } {
  let draft = doc;
  const audioEdits: ProposedCommand[] = [];
  for (const [clipId, newDuration] of durations) {
    const range = resolveTimeline(draft).clips.find((item) => item.clipId === clipId)?.range;
    if (!range) throw new Error(`缺少旁白 ${clipId}`);
    const plan = planNarrationRetime(draft, clipId, newDuration, 'ripple');
    if (plan.blockedByLockedClipIds.length > 0) {
      throw new Error(`旁白重排被定稿锁阻挡：${plan.blockedByLockedClipIds.join(', ')}`);
    }
    const trimCmd = trim(clipId, range.startTick, range.startTick + newDuration);
    const step: ProposedCommand[] =
      newDuration < range.endTick - range.startTick
        ? [trimCmd, ...plan.commands.map((cmd) => ProposedCommandSchema.parse(cmd))]
        : [...plan.commands.map((cmd) => ProposedCommandSchema.parse(cmd)), trimCmd];
    for (const cmd of step) {
      draft = executeWorkCommand(draft, cmd, { source: 'agent' });
      audioEdits.push(cmd);
    }
  }
  return { voiced: draft, audioEdits };
}

export const primitiveWithAction = (
  id: string,
  startSec: number,
  endSec: number,
  actionEndSec: number,
) => ({
  ...shot(id, sec(startSec), sec(endSec)),
  activeTakeId: 'take-1',
  takes: [
    {
      id: 'take-1',
      label: '带动作原语',
      payload: {
        kind: 'primitive_scene' as const,
        objects: [{ id: `${id}-box`, kind: 'callout_card' as const, title: id, body: '内容' }],
        actions: [
          {
            id: `${id}-act`,
            targetId: `${id}-box`,
            kind: 'highlight' as const,
            timing: { atTick: sec(actionEndSec - 0.5) },
            durationTicks: sec(0.5),
            params: {},
          },
        ],
      },
    },
  ],
});

export const overlayTemplate = (
  id: string,
  startSec: number,
  endSec: number,
  props: Extract<Take['payload'], { kind: 'custom_scene' }>['props'],
) => ({
  ...shot(id, sec(startSec), sec(endSec)),
  activeTakeId: 'take-1',
  takes: [
    {
      id: 'take-1',
      label: '整幕原理模板',
      payload: {
        kind: 'custom_scene' as const,
        path: `scenes/${id}.ts`,
        runtime: 'canvas2d' as const,
        props,
      },
    },
  ],
});

export const audioMediaClip = (
  id: string,
  startSec: number,
  endSec: number,
  options?: {
    loop?: boolean;
    loopOffsetTicks?: number;
    effects?: WorkDocument['tracks'][number]['clips'][number]['effects'];
  },
) => ({
  ...clip(id, sec(startSec)),
  activeTakeId: 'take-1',
  range: { startTick: sec(startSec), endTick: sec(endSec) },
  effects: options?.effects ?? [],
  takes: [
    {
      id: 'take-1',
      label: id,
      payload: {
        kind: 'media' as const,
        assetId: `${id}-asset`,
        stream: 'audio' as const,
        ...(options?.loop
          ? {
              playback: { mode: 'play' as const, speed: 1, reverse: false, loop: true },
              ...(options.loopOffsetTicks !== undefined
                ? { loopOffsetTicks: options.loopOffsetTicks }
                : {}),
            }
          : {}),
      },
    },
  ],
});

export function buildMultiActWork(): WorkDocument {
  const assets = ['bgm-full', 'sfx-act1-tail', 'sfx-act2', 'sfx-chime', 'audio-partial-bed'].map(
    (id, index) => ({
      id: `${id}-asset`,
      kind: 'audio' as const,
      sha256: String(index + 1).repeat(64),
      durationTicks: sec(16),
      licenseStatus: 'owned' as const,
      location: { kind: 'archived' as const, path: `assets/${id}.wav` },
    }),
  );
  return WorkDocumentSchema.parse({
    ...work(),
    assets,
    tracks: [
      track(
        'main',
        'main',
        // 第一幕（3 镜头，均含原语动作，最晚分别到 3.50s / 6.69s / 7.26s）
        primitiveWithAction('s1-1-v', 0, 6.81, 3.5),
        primitiveWithAction('s1-2-v', 6.81, 15.24, 6.69),
        primitiveWithAction('s1-3-v', 15.24, 23.88, 7.26),
        // 第二幕（2 镜头）
        primitiveWithAction('s2-1-v', 23.88, 30.91, 4.0),
        primitiveWithAction('s2-2-v', 30.91, 40.69, 5.0),
        // 第三幕（3 镜头）
        primitiveWithAction('s3-1-v', 40.69, 48.72, 4.0),
        primitiveWithAction('s3-2-v', 48.72, 54.49, 3.0),
        primitiveWithAction('s3-3-v', 54.49, 63.67, 4.0),
      ),
      track(
        'voice',
        'voice',
        voice('s1-1-n', sec(0), sec(6.46)),
        voice('s1-2-n', sec(6.81), sec(14.89)),
        voice('s1-3-n', sec(15.24), sec(23.28)),
        voice('s2-1-n', sec(23.88), sec(30.56)),
        voice('s2-2-n', sec(30.91), sec(40.09)),
        voice('s3-1-n', sec(40.69), sec(48.37)),
        voice('s3-2-n', sec(48.72), sec(54.14)),
        voice('s3-3-n', sec(54.49), sec(63.07)),
      ),
      track(
        'overlay',
        'overlay',
        overlayTemplate('ov-act1', 0, 23.88, {
          stages: [
            { at: 0, props: { title: '第一幕阶段一' } },
            { at: 8, props: { title: '第一幕阶段二', beats: [0.5, 2.5] } },
          ],
        }),
        overlayTemplate('ov-act2', 23.88, 40.69, {
          title: '第二幕',
          beats: [0.6, 3.2, 7.0],
        }),
        overlayTemplate('ov-act3', 40.69, 63.67, {
          title: '第三幕',
          beats: [0.8, 4.0],
        }),
        shot('ov-watermark', sec(0), sec(63.67)),
      ),
      track(
        'bgm',
        'audio',
        audioMediaClip('bgm-full', 0, 63.67, {
          loop: true,
          loopOffsetTicks: 12_000,
          effects: [
            {
              id: 'bgm-gain',
              kind: 'gain',
              range: { startTick: 0, endTick: sec(63.67) },
              gainDb: -18,
              fadeInTicks: sec(0.5),
              fadeOutTicks: sec(1.2),
            },
          ],
        }),
      ),
      track(
        'sfx',
        'audio',
        // 第一幕末尾点状音效（s1-3-v 缩短后会超出尾点，需夹回尾点前）
        audioMediaClip('sfx-act1-tail', 23.45, 23.57),
        // 第二幕点状音效（跟随前移 6.43s）
        audioMediaClip('sfx-act2', 40.26, 40.56),
        // 跨第二/三幕切点的 0.8s 短音效（入点在 s2-2-v 内，整体前移 6.43s）
        audioMediaClip('sfx-chime', 40.5, 41.3),
        // 覆盖第 2-3 幕部分区间的长音乐（非全片、非点状音效，应保持不动）
        audioMediaClip('audio-partial-bed', 23.88, 54.49),
      ),
    ],
  });
}
