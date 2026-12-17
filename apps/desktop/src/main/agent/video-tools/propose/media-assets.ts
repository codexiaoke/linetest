import type { AssetRecord, VideoToolInput, WorkCommand, WorkDocument } from '@linetest/contracts';
import { ticksToSec } from '@linetest/core';
import type { PluginMedia } from '@linetest/plugin-sdk';
import { encodeInspectionImage } from '../../../domains/export/index.js';
import { ingestAsset, ingestGeneratedMedia } from '../../../domains/media/index.js';
import { directorAssetPath, type ToolContext } from '../tool-context.js';

type AddMediaInput = NonNullable<VideoToolInput<'inspect_media'>['importFrom']>;

async function acquireIncomingMedia(
  ctx: ToolContext,
  parsed: AddMediaInput,
): Promise<{ media?: PluginMedia; localAbsolutePath?: string }> {
  const { services, request } = ctx;
  if (parsed.source === 'local') {
    if (!services.resolveAuthorizedFile) {
      throw new Error('当前作品还没有授权素材文件夹，请用户在输入框中添加或拖入素材文件夹。');
    }
    const resolved = services.resolveAuthorizedFile(parsed.folderId, parsed.relativePath);
    return { localAbsolutePath: resolved.absolutePath };
  }
  if (parsed.source === 'generate') {
    if (!services.generatePluginImage) {
      throw new Error(
        '还没有接入图片生成服务，请用户在「设置 → 扩展能力」里启用并配置图片生成插件。',
      );
    }
    return { media: await services.generatePluginImage(parsed.pluginId, parsed.prompt, request) };
  }
  if (!services.fetchPluginMedia) {
    throw new Error(
      '还没有接入素材源服务，请用户在「设置 → 扩展能力」里启用并配置素材源插件；也可以用 ask_user（kind: pick_files）请用户从电脑里选素材。',
    );
  }
  return { media: await services.fetchPluginMedia(parsed.pluginId, parsed.itemId, request) };
}

interface IngestedMediaResult {
  asset: AssetRecord;
  commands: WorkCommand[];
  discard?: (() => void) | undefined;
}

async function ingestAcquiredMedia(
  ctx: ToolContext,
  currentWork: WorkDocument,
  acquired: { media?: PluginMedia; localAbsolutePath?: string },
): Promise<IngestedMediaResult> {
  if (acquired.localAbsolutePath) {
    return ingestAsset(ctx.editor.repo.directory, currentWork, acquired.localAbsolutePath, {
      type: 'import_asset',
      filePath: acquired.localAbsolutePath,
      signal: ctx.request,
    });
  }
  if (acquired.media) {
    return ingestGeneratedMedia(ctx.editor.repo.directory, currentWork, acquired.media, {
      signal: ctx.request,
    });
  }
  throw new Error('缺少待导入的媒体内容');
}

/** 生成图先缩略，失败或取消时尚未登记。归档后只返回公开的文件名或作品内路径。 */
export async function importOrGenerateMediaTool(ctx: ToolContext, parsed: AddMediaInput) {
  const { editor, request, services } = ctx;
  const acquired = await acquireIncomingMedia(ctx, parsed);
  request.throwIfAborted();
  let thumbnail;
  if (parsed.source === 'generate' && acquired.media) {
    const { bytes, filename } = acquired.media;
    thumbnail = services.encodeThumbnail
      ? await services.encodeThumbnail(bytes, filename)
      : await encodeInspectionImage(
          bytes,
          640,
          /\.jpe?g$/i.test(filename) ? 'image/jpeg' : 'image/png',
        );
  }
  request.throwIfAborted();
  ctx.base.assertCurrent();
  const currentWork = editor.repo.work;
  const ingested = await ingestAcquiredMedia(ctx, currentWork, acquired);
  try {
    request.throwIfAborted();
    if (editor.repo.work !== currentWork) throw new Error('素材归档期间作品已修改，请重试');
    ctx.base.assertCurrent();
    const { commands, asset } = ingested;
    if (commands.length) editor.command(commands);
    services.onMediaIngested?.(asset);
    const location = directorAssetPath(asset);
    return {
      assetId: asset.id,
      kind: asset.kind,
      ...('external' in location ? { externalFileName: location.path } : { path: location.path }),
      ...(asset.durationTicks && { durationSec: ticksToSec(asset.durationTicks) }),
      deduplicated: !commands.length,
      ...(thumbnail && { thumbnail }),
    };
  } catch (error) {
    if (
      !editor.repo.work.assets.some((asset) => asset.location.path === ingested.asset.location.path)
    ) {
      ingested.discard?.();
    }
    throw error;
  }
}
