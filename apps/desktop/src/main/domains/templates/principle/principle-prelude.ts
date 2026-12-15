/**
 * 原理模板共享 Canvas 2D 前置底座组装与多阶段 `stages` / `measureElements` 包装器。
 */

import {
  formatSceneTemplateHeader,
  PRINCIPLE_STAGE_DIP_SEC,
  type PrincipleTemplateId,
} from '@linetest/contracts';
import { SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS } from '@linetest/scene-runtime';
import {
  PRINCIPLE_STAGE_DIP_IN_START_RATIO,
  PRINCIPLE_STAGE_DIP_OUT_END_RATIO,
  PRINCIPLE_SUBTITLE_GAP_PX,
  PRINCIPLE_WRAP_NO_END_CHARS,
  PRINCIPLE_WRAP_NO_START_CHARS,
} from './principle-types.js';
import sharedPreludeTpl from './sources/shared-prelude.tpl.js?raw';

function buildSharedPrelude(): string {
  const tokens: Readonly<Record<string, string>> = {
    __LT_SUB_RESERVE_16X9__: String(SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS['16:9']),
    __LT_SUB_RESERVE_9X16__: String(SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS['9:16']),
    __LT_SUB_GAP_AT_1080__: String(PRINCIPLE_SUBTITLE_GAP_PX),
    __LT_STAGE_DIP_SEC__: String(PRINCIPLE_STAGE_DIP_SEC),
    __LT_STAGE_DIP_OUT_END_RATIO__: String(PRINCIPLE_STAGE_DIP_OUT_END_RATIO),
    __LT_STAGE_DIP_IN_START_RATIO__: String(PRINCIPLE_STAGE_DIP_IN_START_RATIO),
    __LT_WRAP_NO_START__: PRINCIPLE_WRAP_NO_START_CHARS,
    __LT_WRAP_NO_END__: PRINCIPLE_WRAP_NO_END_CHARS,
  };
  let out = sharedPreludeTpl;
  for (const [token, value] of Object.entries(tokens)) {
    out = out.replaceAll(token, () => value);
  }
  return out;
}

/**
 * 所有原理模板共用的 Canvas 2D 绘图与节拍工具前置源码。
 * 拼接在每个原理模板源码顶部，遵守纯帧确定性边界（无外部 import、无随机数、无挂钟时间）。
 */
export const PRINCIPLE_SHARED_PRELUDE = buildSharedPrelude();

/**
 * 将单阶段原理模板源码包装为支持通用 `stages`（多状态切换 + 0.3s 先淡出再淡入确定性 dip 过渡）与
 * `measureElements`（仅上报当前可见阶段的真实前景内容框）的完整可执行源码，并在首行写入机器可读版本标记。
 */
export function wrapPrincipleTemplateBody(
  templateId: PrincipleTemplateId,
  templateBody: string,
): string {
  const singleStageMarker = 'export function renderFrame(ctx)';
  if (!templateBody.includes(singleStageMarker)) {
    throw new Error('原理模板源码缺少 export function renderFrame(ctx) 入口');
  }
  const header = formatSceneTemplateHeader(templateId);
  const wrappedBody = templateBody.replace(singleStageMarker, 'function __pRenderSingleStage(ctx)');
  return `${header}\n${PRINCIPLE_SHARED_PRELUDE}\n${wrappedBody}\nexport function renderFrame(ctx) {\n  return __pRenderWithStages(ctx, __pRenderSingleStage);\n}\nexport function measureElements(ctx) {\n  return __pMeasurePrincipleElements(ctx);\n}\n`;
}
