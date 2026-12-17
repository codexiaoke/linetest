import {
  findBuiltinStyleKit,
  type ApplyStyleKitCommand,
  type VideoToolInput,
} from '@linetest/contracts';
import type { ToolContext } from '../tool-context.js';

/** 风格、闪避和转场同卡提交，定稿冲突由编辑器整卡拦截，不跳过锁定端点。 */
export function applyStyleKitTool(ctx: ToolContext, input: VideoToolInput<'apply_style_kit'>) {
  const kit =
    ctx.services.templates?.resolveStyleKit(input.styleKitId) ??
    findBuiltinStyleKit(input.styleKitId);
  if (!kit) throw new Error('找不到指定风格包：' + input.styleKitId);
  const { duckingEnabled, duckingGainDb } = kit.audioPackage;
  const command: ApplyStyleKitCommand = {
    type: 'apply_style_kit',
    styleKitId: kit.id,
    styleKitName: kit.name,
    ...(input.blueprintId && { blueprintId: input.blueprintId }),
    visualTheme: kit.visualTheme,
    ...(input.applyAudioMix !== false && { audioMix: { duckingEnabled, duckingGainDb } }),
    ...(input.applyTransitions && {
      preferredTransition: kit.preferredTransition,
      ...(kit.transitionPalette && { transitionPalette: kit.transitionPalette }),
      ...(input.preserveTransitionKinds !== undefined && {
        preserveTransitionKinds: input.preserveTransitionKinds,
      }),
    }),
  };
  return ctx.propose(
    input.summary ?? '整片应用「' + kit.name + '」',
    [command],
    [],
    input.supersedesCardId,
  );
}
