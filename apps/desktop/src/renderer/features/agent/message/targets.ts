import { TICKS_PER_SECOND, type AssetRecord, type WorkbenchSnapshot } from '@linetest/contracts';
import { tickFrame, type Send, type WorkView } from '../../../shared/model';

export type MessageTargets = NonNullable<ReturnType<typeof messageTargets>>;
export interface MessageNavigation {
  seek?: ((frame: number) => void) | undefined;
  select?: ((id: string, frame: number) => void) | undefined;
}
export interface FileTarget {
  path: string;
  asset?: AssetRecord;
  reveal?: () => void;
}
const key = (path: string) => path.replace(/\\/g, '/').replace(/^\.\//, '').normalize('NFC');

function addUnique<T>(map: Map<string, T | null>, name: string, item: T) {
  if (name) map.set(name, map.has(name) && map.get(name) !== item ? null : item);
}

function fileTargets(view: WorkView, jobs: WorkbenchSnapshot['jobs'], send: Send) {
  const files = new Map<string, FileTarget | null>();
  for (const asset of view.work.assets) {
    const path =
      asset.location.kind === 'archived' && view.workDirectory
        ? view.workDirectory + '/' + asset.location.path
        : asset.location.path;
    const entry: FileTarget = {
      path,
      asset,
      reveal: () => void send({ type: 'reveal_asset', assetId: asset.id }),
    };
    for (const alias of [path, asset.location.path, asset.id, key(path).split('/').at(-1) ?? ''])
      addUnique(files, key(alias), entry);
  }
  for (const job of jobs) {
    if (job.kind !== 'export' || job.state.status !== 'completed' || !job.state.outputPath)
      continue;
    const path = job.state.outputPath;
    if (!files.has(key(path)))
      files.set(key(path), {
        path,
        reveal: () => void send({ type: 'reveal_exported_file', jobId: job.id }),
      });
  }
  return files;
}

/** 同名片段或素材不猜测目标。文件仅按当前作品已登记的 ID 定位，绝不把回复路径交给宿主。 */
export function messageTargets(
  view: WorkbenchSnapshot['view'],
  jobs: WorkbenchSnapshot['jobs'],
  send: Send,
  nav: MessageNavigation,
) {
  if (view.status === 'empty') return;
  const files = fileTargets(view, jobs, send);
  const clips = new Map<string, (() => void) | null>();
  const times = new Map(view.timeline.clips.map((t) => [t.clipId, t.startFrame]));
  const end = view.timeline.clips.reduce((max, t) => Math.max(max, t.endFrame), 0);
  for (const track of view.work.tracks) {
    for (const clip of track.clips) {
      const frame = times.get(clip.id);
      if (frame === undefined || !nav.select) continue;
      const locate = () => nav.select?.(clip.id, frame);
      addUnique(clips, clip.title.trim(), locate);
      addUnique(clips, clip.id, locate);
    }
  }
  return {
    file: (path: string) => files.get(key(path)),
    clip: (name: string) => clips.get(name),
    time: (seconds: number) => {
      if (!nav.seek || !Number.isFinite(seconds) || seconds < 0) return;
      const ticks = Math.round(seconds * TICKS_PER_SECOND);
      if (!Number.isSafeInteger(ticks)) return;
      const frame = tickFrame(ticks, view.work.fps);
      if (frame < end) return () => nav.seek?.(frame);
    },
  };
}

/** 仅对明确的秒数或时间码做跳转，不把普通时长、链接参数当作定位指令。 */
export const referencePattern =
  /第\s*\d+(?:\.\d+)?\s*秒|(?<![\d:.])(?:\d+:)?\d{1,3}:[0-5]\d(?:\.\d{1,3})?(?![\d:]|\.\d)|「[^」\n]+」|《[^》\n]+》|“[^”\n]+”/g;
export function timestampSeconds(value: string) {
  if (value.startsWith('第')) return Number(value.slice(1, -1));
  return value.split(':').reduce((total, unit) => total * 60 + Number(unit), 0);
}
