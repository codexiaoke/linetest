import {
  centerOfMass,
  gripBall,
  inspect,
  jump,
  locomotion,
  parseMotion,
  sample,
  sequence,
  type Motion,
} from 'actrig';
import presets from './actrig-motions.json' with { type: 'json' };

// 作品只存动作名和自定义轨道。已发布的预设按名称保持语义稳定，避免重开作品时动作漂移。
const library = new Map(presets.map((input) => [input.name, parseMotion(input)]));

function resolveClip(input: unknown): Motion {
  if (typeof input !== 'string') return parseMotion(input);
  const motion = library.get(input);
  if (!motion) throw new Error(`未知动作「${input}」，可用动作：${[...library.keys()].join('、')}`);
  return motion;
}

/** 在 setup 中解析一次。串联时继承上段落脚位置和朝向，避免每次切换动作都回到原点。 */
function resolve(input: unknown): Motion {
  if (!Array.isArray(input)) return resolveClip(input);
  return sequence('组合动作', input.map(resolveClip), { transition: 0.3, accumulate: true });
}

/** 只提供确定性的动作数据与绝对时间采样，绘图留在浏览器的 Canvas2D 宿主。 */
export const actrig = Object.freeze({
  names: Object.freeze([...library.keys()]),
  resolve,
  locomotion,
  jump,
  centerOfMass,
  gripBall,
  sample,
  inspect,
});

/** 在离屏制卡阶段扫描一次原始动作。镜头、站位和时长重映射仍需导演看预览确认。 */
export function inspectActrigMotion(input: unknown) {
  const motion = resolve(input);
  const keys = Object.values(motion.tracks).reduce((count, rows) => count + rows.length, 0);
  // 全段检查还会细分旋转、扫描每个关键帧，长镜头留给分段检查，不能误报为通过。
  if (motion.duration > 30 || keys > 2000) {
    return [
      {
        code: 'ACTRIG_SCAN_SKIPPED',
        message: '动作超过 30 秒或 2000 个关键帧，未做全段检查，请分段复核。',
      },
    ];
  }
  const { issues, warnings } = inspect(motion);
  return [...issues, ...warnings].map((item) => ({
    code: item.code,
    message: `动作${issues.includes(item) ? '错误' : '提示'} · ${item.time.toFixed(3)} 秒 · ${item.target} · ${item.hint}`,
  }));
}
