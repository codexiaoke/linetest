import {
  VisualNoteSchema,
  type AssetRecord,
  type AssetUnderstanding,
  type VisualNote,
} from '@linetest/contracts';
import { awaitWithAbort } from '../../../infra/abort.js';
import type { AssetAnalysisCache } from './asset-analysis-cache.js';
import { renderAssetContactSheet } from './asset-analysis-images.js';
import { analysisFfmpeg } from './asset-analysis-source.js';

/** 仅更新明确指定的素材或零基镜头场记，不清空其他已保存的观察。 */
export interface VisualNotesPatch {
  visualNote?: VisualNote;
  shotNotes?: Readonly<Record<number, VisualNote>>;
}

/** 视觉描述由宿主按需注入，默认不会向外部传递任何素材。 */
export type DescribeVisual = (input: {
  asset: AssetRecord;
  understanding: AssetUnderstanding;
  contactSheetJpeg?: Uint8Array;
  imageJpeg?: Uint8Array;
  signal: AbortSignal;
}) => Promise<VisualNotesPatch | undefined>;

/** 整批校验后再写缓存。显式保存可覆盖，自动描述只填缺项。 */
export function applyVisualNotes(base: AssetUnderstanding, patch: VisualNotesPatch) {
  const result = { ...base };
  if (patch.visualNote !== undefined) result.visualNote = VisualNoteSchema.parse(patch.visualNote);
  for (const [key, value] of Object.entries(patch.shotNotes ?? {})) {
    const index = Number(key);
    const shot = base.shots[index];
    if (!shot || key !== String(index)) throw new Error('场记镜头序号超出范围');
    if (result.shots === base.shots) result.shots = base.shots.slice();
    result.shots[index] = { ...shot, visualNote: VisualNoteSchema.parse(value) };
  }
  return result;
}

/** 描述失败只影响可选场记，取消仍须终止本次分析，不能发布迟到的观察。 */
export async function describeAsset(
  cache: AssetAnalysisCache,
  options: { describeVisual?: DescribeVisual; ffmpegPath: () => string | undefined },
  result: AssetUnderstanding,
  input: { asset: AssetRecord; signal: AbortSignal; imageJpeg?: Uint8Array | undefined },
) {
  const { asset, signal, imageJpeg } = input;
  if (
    !options.describeVisual ||
    result.kind === 'audio' ||
    result.visualNote ||
    result.shots.some((shot) => shot.visualNote)
  )
    return { result };
  try {
    let contactSheetJpeg: Uint8Array | undefined;
    if (result.kind === 'video') {
      const binary = await analysisFfmpeg(options.ffmpegPath(), signal);
      const sheet = await renderAssetContactSheet(binary, cache, result, signal);
      contactSheetJpeg = Buffer.from(sheet.contactSheet.data, 'base64');
    }
    signal.throwIfAborted();
    const patch = await awaitWithAbort(
      options.describeVisual({
        asset: structuredClone(asset),
        understanding: structuredClone(result),
        signal,
        ...(imageJpeg && { imageJpeg }),
        ...(contactSheetJpeg && { contactSheetJpeg }),
      }),
      signal,
    );
    if (!patch) return { result };
    const notes = structuredClone(patch);
    const next = applyVisualNotes(result, notes);
    await cache.update(next, signal);
    return { result: next, patch: notes };
  } catch {
    signal.throwIfAborted();
    return { result };
  }
}
