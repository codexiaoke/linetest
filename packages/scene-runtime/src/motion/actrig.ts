import {
  defineCharacter,
  plantFeet,
  projectPoint,
  centerOfMass,
  gripBall,
  inspect,
  jump,
  locomotion,
  parseMotion,
  sample,
  sequence,
  type Actor,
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
  defineCharacter,
  plantFeet,
  projectPoint,
  centerOfMass,
  gripBall,
  sample,
  inspect,
});

/** 在离屏制卡阶段扫描一次原始动作。镜头、站位和时长重映射仍需导演看预览确认。 */
export function inspectActrigMotion(input: unknown) {
  return diagnose(resolve(input));
}

function diagnose(motion: Motion, actor?: Actor) {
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
  const { issues, warnings } = inspect(motion, actor ? { actor } : {});
  return [...issues, ...warnings].map((item) => ({
    code: item.code,
    message: `动作${issues.includes(item) ? '错误' : '提示'} · ${item.time.toFixed(3)} 秒 · ${item.target} · ${item.hint}`,
  }));
}

/** 每次制卡独立收集实际采样轨道。避免预览和导出重跑全段检查，不保留导演脚本的可变引用。 */
export function createActrigScan(input: unknown) {
  const tracks = new Map<string, { motion: Motion; actor: Actor }>();
  const seen = new WeakMap<Motion, Set<string>>();
  let skipped = false;
  function record(motion: Motion, actor: Actor = {}) {
    // 站位和水平旋转不改变相对距离；体型与缩放会改变可达性与腾空高度。
    if (skipped) return;
    const shape = {
      scale: actor.scale ?? 1,
      ...(actor.character ? { character: defineCharacter(actor.character) } : {}),
    };
    const key = JSON.stringify([shape.scale, shape.character?.build]);
    const keys = seen.get(motion) ?? new Set<string>();
    if (keys.has(key)) return;
    keys.add(key);
    seen.set(motion, keys);
    // 首帧与中点可能分别构造相同轨道，重复采样不占用检查名额。
    const copy = parseMotion(motion);
    const identity = key + JSON.stringify(copy);
    if (tracks.has(identity)) return;
    if (tracks.size >= 8) {
      skipped = true;
      return;
    }
    tracks.set(identity, { motion: copy, actor: shape });
  }
  const toolkit = Object.freeze({
    ...actrig,
    sample: ((motion, time, actor?: Actor) => {
      const pose = sample(motion, time, actor);
      record(motion, actor);
      return pose;
    }) satisfies typeof sample,
  });
  const declared = input === undefined ? undefined : resolve(input);
  function finish() {
    if (!tracks.size && declared) record(declared);
    const result = Array.from(tracks.values()).flatMap(({ motion, actor }) =>
      diagnose(motion, actor).map((item) => ({
        ...item,
        message: motion.name + ' · ' + item.message,
      })),
    );
    if (skipped)
      result.push({
        code: 'ACTRIG_SCAN_SKIPPED',
        message: '本次仅检查前 8 组动作与体型，请分段复核。',
      });
    return result;
  }
  return { toolkit, finish };
}
