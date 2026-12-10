import { z } from 'zod';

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
