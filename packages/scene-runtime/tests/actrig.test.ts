import { expect, it } from 'vitest';
import { inspectActrigMotion, MOTION_TOOLKIT } from '../src/index.js';

const rig = MOTION_TOOLKIT.actrig;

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
