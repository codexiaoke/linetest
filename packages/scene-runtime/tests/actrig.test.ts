import { expect, it } from 'vitest';
import { inspectActrigMotion, MOTION_TOOLKIT } from '../src/index.js';

const rig = MOTION_TOOLKIT.actrig;

it('跑步与手掌贴球可在同一帧使用，回看时不污染动作或其他角色', () => {
  const action = rig.locomotion(
    rig.resolve({
      name: '运球',
      duration: 2,
      tracks: {
        root: [
          [0, [0, 0, 0]],
          [2, [300, 0, 0]],
        ],
        rightWrist: [[0, [0, -23, 36]]],
      },
    }),
    { gait: 'run' },
  );
  const pose = rig.sample(action, 0.72, { scale: 1.04 });
  const { palm, normal } = pose.right;
  const center: [number, number, number] = [
    palm[0] + 12 * normal[0],
    palm[1] + 12 * normal[1],
    palm[2] + 12 * normal[2],
  ];
  const grip = rig.gripBall(pose, { center, radius: 12, right: 1 });
  expect(grip.left).toEqual(pose.left);
  expect(grip.right.fingers).not.toEqual(pose.right.fingers);
  const [x, y, z] = grip.right.palm;
  expect(Math.hypot(x - center[0], y - center[1], z - center[2])).toBeCloseTo(12);
  expect(rig.sample(action, 0.72, { scale: 1.04 })).toEqual(pose);
});

it('内置动作可逐一解析，整段采样未报告碰撞、滑步或不可达目标', () => {
  expect(rig.names).toHaveLength(21);
  for (const name of rig.names) {
    const motion = rig.resolve(name);
    expect(motion.name).toBe(name);
    expect(Object.isFrozen(motion.tracks)).toBe(true);
    expect(inspectActrigMotion(name), name).toEqual([]);
  }
});

it('挥手转身按绝对时间重算，回看背面与转回正面互不影响', () => {
  const motion = rig.resolve(['挥手致意', '转身回望']);
  expect(motion.duration).toBe(7.9);
  const back = rig.sample(motion, 5.42);
  expect(back.yaw).toBeCloseTo(Math.PI, 1);
  const wave = rig.sample(motion, 1.5);
  expect(wave.right.wrist[1]).toBeGreaterThan(wave.right.shoulder[1]);
  expect(rig.sample(motion, 9).yaw).toBeCloseTo(0);
  expect(rig.sample(motion, 5.42)).toEqual(back);
});

it('原创轨道与预设串联时保留独立副本，不会因编辑原始数据改变已准备的帧', () => {
  const input = {
    name: '点头',
    duration: 1,
    tracks: {
      nod: [
        [0, 0],
        [0.5, 20],
        [1, 0],
      ],
    },
  };
  const action = rig.resolve([input, '挥手致意']);
  input.tracks.nod.length = 0;
  expect(action.duration).toBe(4.1);
  expect(rig.sample(action, 0.5).pitch).not.toBe(rig.sample(action, 0).pitch);
  expect(() => rig.resolve(input)).toThrow('缺少关键帧');
  expect(() => rig.resolve('不存在的动作')).toThrow('未知动作');
  expect(() => rig.resolve({ ...input, tracks: { wrong: [[0, 0]] } })).toThrow('未知轨道');
  expect(inspectActrigMotion({ ...input, duration: 31, tracks: {} })).toMatchObject([
    { code: 'ACTRIG_SCAN_SKIPPED' },
  ]);
});
