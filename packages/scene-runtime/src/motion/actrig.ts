import {
  centerOfMass,
  defineCharacter,
  defineHuman,
  distanceCm,
  gripBall,
  gripCup,
  inspect,
  jump,
  locomotion,
  massProperties,
  parseMotion,
  plantFeet,
  projectPoint,
  retargetMotion,
  sample,
  sequence,
  type Actor,
  type Issue,
  type Motion,
  type SequenceOptions,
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

/** 在 setup 中解析一次。串联时默认继承上段落脚位置和朝向，可传 actor 适配自定义体型腿长。 */
function resolve(input: unknown, options?: SequenceOptions): Motion {
  if (!Array.isArray(input)) return resolveClip(input);
  return sequence('组合动作', input.map(resolveClip), {
    transition: 0.3,
    accumulate: true,
    ...options,
  });
}

/** 只提供确定性的动作数据与绝对时间采样，绘图留在浏览器的 Canvas2D 宿主。 */
export const actrig = Object.freeze({
  names: Object.freeze([...library.keys()]),
  resolve,
  sequence,
  locomotion,
  jump,
  defineCharacter,
  defineHuman,
  retargetMotion,
  plantFeet,
  projectPoint,
  centerOfMass,
  massProperties,
  distanceCm,
  gripBall,
  gripCup,
  sample,
  inspect,
});

/** 在离屏制卡阶段扫描一次原始动作。镜头、站位和时长重映射仍需导演看预览确认。 */
export function inspectActrigMotion(input: unknown, actor?: Actor) {
  return diagnose(resolve(input, actor ? { actor } : undefined), actor);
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

// 站位和水平旋转不改变相对距离；人体尺寸、外观体型与缩放会改变可达性、重心和碰撞边界。
function actorShape(actor: Actor): { shape: Actor; key: string } {
  const scale = actor.scale ?? 1;
  if (actor.human) {
    const normalized = defineHuman({
      ...actor.human,
      ...(actor.character ? { character: actor.character } : {}),
    });
    return {
      shape: { scale, human: normalized.human, character: normalized.character },
      key: JSON.stringify([scale, normalized.human]),
    };
  }
  const character = actor.character ? defineCharacter(actor.character) : undefined;
  return {
    shape: { scale, ...(character ? { character } : {}) },
    key: JSON.stringify([scale, character?.build, character?.headScale]),
  };
}

function issueMetric(issue: Issue): { value: number; text: string } {
  if ('errorCm' in issue) {
    return { value: issue.errorCm, text: `${issue.errorCm.toFixed(2)} cm` };
  }
  return { value: issue.angleDeg, text: `${issue.angleDeg.toFixed(1)}°` };
}

type PropIssueRecord = { code: string; value: number; message: string };

function collectPropIssues(
  bucket: Map<string, PropIssueRecord>,
  label: string,
  base: readonly Issue[],
  next: readonly Issue[],
) {
  const existing = new Set(base.map((item) => `${item.code}:${item.target}`));
  for (const item of next) {
    const pair = `${item.code}:${item.target}`;
    if (existing.has(pair)) continue;
    const metric = issueMetric(item);
    const key = `${label}:${pair}`;
    const prev = bucket.get(key);
    if (prev && prev.value >= metric.value) continue;
    bucket.set(key, {
      code: item.code,
      value: metric.value,
      message: `${label} · 动作错误 · ${item.time.toFixed(3)} 秒 · ${item.target} · ${metric.text}`,
    });
  }
}

/** 每次制卡独立收集实际采样轨道与道具抓取诊断。避免预览和导出重跑全段检查，不保留可变引用。 */
export function createActrigScan(input: unknown) {
  const tracks = new Map<string, { motion: Motion; actor: Actor }>();
  const propIssues = new Map<string, PropIssueRecord>();
  const seen = new WeakMap<Motion, Set<string>>();
  let skipped = false;
  function record(motion: Motion, actor: Actor = {}) {
    if (skipped) return;
    const { shape, key } = actorShape(actor);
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
    gripCup: ((pose, cup) => {
      const next = gripCup(pose, cup);
      collectPropIssues(propIssues, '抓杯', pose.issues, next.issues);
      return next;
    }) satisfies typeof gripCup,
    gripBall: ((pose, ball) => {
      const next = gripBall(pose, ball);
      collectPropIssues(propIssues, '持球', pose.issues, next.issues);
      return next;
    }) satisfies typeof gripBall,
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
    for (const { code, message } of propIssues.values()) result.push({ code, message });
    if (skipped)
      result.push({
        code: 'ACTRIG_SCAN_SKIPPED',
        message: '本次仅检查前 8 组动作与体型，请分段复核。',
      });
    return result;
  }
  return { toolkit, finish };
}
