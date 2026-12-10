import { z } from 'zod';

/** 多阶段原理模板最多允许的阶段数。 */
export const PRINCIPLE_MAX_STAGES = 8;

/** 相邻阶段之间的固定确定性 dip 过渡总时长（秒：前半旧阶段淡出、谷底纯底板、后半新阶段淡入）。 */
export const PRINCIPLE_STAGE_DIP_SEC = 0.3;

/** 单个阶段的结构化配置（按 `at` 严格递增推进，每个阶段均携带该模板的完整参数）。 */
export interface PrincipleTemplateStage<TProps> {
  readonly at: number;
  readonly props: TProps;
}

/** 原理模板校验后的参数形态：单阶段完整参数，或 1–8 个按时刻推进的多阶段 `stages` 包装。 */
export type PrincipleTemplateStagedProps<TProps> =
  TProps | { readonly stages: readonly PrincipleTemplateStage<TProps>[] };

/**
 * 为指定原理模板的严格单阶段 Schema 构造对应的多阶段 `stages` 严格校验 Schema。
 * 每个阶段的 `props` 复用同一单阶段严格 Schema（禁止嵌套 `stages`），并强制 `at >= 0` 且严格递增。
 */
export function createPrincipleStagesSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z
    .strictObject({
      stages: z
        .array(
          z
            .strictObject({
              at: z
                .number({ error: '阶段起始时刻 at 必须为数字（单位：秒）' })
                .finite('阶段起始时刻 at 必须为有限数字')
                .min(0, '阶段起始时刻 at 不能小于 0 秒')
                .describe('该阶段相对片段起点的切换时刻（秒，首项可为 0，后续必须严格递增）'),
              props: itemSchema,
            })
            .describe('单个阶段的时间与完整模板参数'),
          { error: 'stages 必须为阶段对象数组' },
        )
        .min(1, 'stages 至少需要 1 个阶段')
        .max(PRINCIPLE_MAX_STAGES, `stages 最多允许 ${PRINCIPLE_MAX_STAGES} 个阶段`)
        .superRefine((stages, ctx) => {
          for (let i = 1; i < stages.length; i++) {
            const prev = stages[i - 1];
            const curr = stages[i];
            if (prev && curr && curr.at <= prev.at) {
              ctx.addIssue({
                code: 'custom',
                path: [i, 'at'],
                message: `第 ${i + 1} 个阶段的起始时刻（${curr.at}s）必须严格大于前一个阶段（${prev.at}s）`,
              });
            }
          }
        })
        .describe(
          '可选多阶段时间轴（最多 8 个阶段，按 at 严格递增切换并做 0.3 秒先淡出再淡入的确定性 dip 过渡）',
        ),
    })
    .describe('多阶段原理模板参数包装');
}

/**
 * 原理模板共用的节拍时间轴 Schema（单位：秒，相对当前片段起点，单调不减）。
 *
 * 置于零内部依赖的基础模块中，供 `principle-templates.ts` 与所有独立原理模板子模块共同引用，
 * 避免各子模块复制校验实现或反向依赖注册表引发 ESM 模块循环依赖。
 *
 * 导演使用旁白词级时间戳换算 `beats` 的标准公式：
 *   `beatSec = (word.startTick - clip.range.startTick) / 60000`
 * 其中时间轴底层固定为 `60,000 ticks/s`；当某步无需绑定具体词时，可省略整个 `beats` 字段，
 * 模板将按片段总时长自动均分每一步的揭示时刻。
 */
export const PrincipleBeatsSchema = z
  .array(
    z
      .number({ error: '节拍时间必须为数字（单位：秒）' })
      .finite('节拍时间必须为有限数字')
      .min(0, '节拍时间不能小于 0 秒'),
    { error: 'beats 必须为数字数组（单位：秒）' },
  )
  .max(32, '节拍数量最多允许 32 个')
  .superRefine((beats, ctx) => {
    for (let i = 1; i < beats.length; i++) {
      const prev = beats[i - 1];
      const curr = beats[i];
      if (prev !== undefined && curr !== undefined && curr < prev) {
        ctx.addIssue({
          code: 'custom',
          path: [i],
          message: `第 ${i + 1} 个节拍时间（${curr}s）不能早于前一个节拍（${prev}s），节拍必须单调不减`,
        });
      }
    }
  })
  .describe(
    '每一步视觉揭示的触发时刻数组（单位：秒，相对片段起点，单调不减）；缺省时按片段总时长均分。用旁白词级时间戳换算时按 (词的 startTick - 片段 startTick) / 60000 计算。',
  );
