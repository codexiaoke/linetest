import { TICKS_PER_SECOND } from '../shared/time.js';
import type { AssetRecord } from './provenance.js';
import { ClipSchema } from './work.js';

/** 构造登记素材片段的具名入参。 */
export interface CreateMediaClipInput {
  asset: AssetRecord;
  title: string;
  startTick: number;
  id: string;
  takeId: string;
}

/** 导入和再次插入共用相同的默认轨道；字体、图像序列尚无独立入轨入口。 */
export function mediaTrackKind(kind: AssetRecord['kind']) {
  if (kind === 'image') return 'overlay';
  if (kind === 'video') return 'main';
  if (kind === 'audio') return 'audio';
}

/** 构造登记素材的标准片段。优先采用探测时长，未知时长默认四秒。 */
export function createMediaClip({ asset, title, startTick, id, takeId }: CreateMediaClipInput) {
  return ClipSchema.parse({
    id,
    title,
    activeTakeId: takeId,
    range: { startTick, endTick: startTick + (asset.durationTicks ?? 4 * TICKS_PER_SECOND) },
    takes: [
      {
        id: takeId,
        label: title,
        payload: {
          kind: 'media',
          assetId: asset.id,
          stream: asset.kind === 'audio' ? 'audio' : 'visual',
        },
      },
    ],
    ...(asset.kind === 'image' && {
      transform: {
        x: 0.1,
        y: 0.1,
        width: 0.8,
        height: 0.8,
        rotationDegrees: 0,
        opacity: 1,
        blendMode: 'normal',
        fit: 'contain',
      },
    }),
  });
}
