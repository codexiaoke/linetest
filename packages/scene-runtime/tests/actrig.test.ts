import { expect, it } from 'vitest';
import { createActrigScan, inspectActrigMotion, MOTION_TOOLKIT } from '../src/index.js';

const rig = MOTION_TOOLKIT.actrig;

it.each([false, true])('跑动中贴球后回看不污染动作或其他角色，重心联动 %s', (balance) => {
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
    { gait: 'run', balance },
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

it('内置动作保留旧版轨道，仅旧封盖与转体提示腾空重心偏差', () => {
  expect(rig.names).toHaveLength(23);
  expect(rig.names).toContain('起跳封盖·重心版');
  expect(rig.names).toContain('腾空转体·重心版');
  for (const name of rig.names) {
    const motion = rig.resolve(name);
    expect(motion.name).toBe(name);
    expect(Object.isFrozen(motion.tracks)).toBe(true);
    const legacy = name === '起跳封盖' || name === '腾空转体';
    expect(inspectActrigMotion(name), name).toEqual(
      legacy ? [{ code: 'FLIGHT_DRIFT', message: expect.stringContaining('动作提示') }] : [],
    );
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

it('双脚起跳按世界重力生成，工作台乱序回看与正常播放共用重心', () => {
  const actor = { scale: 1.1 };
  const jump = rig.jump(rig.resolve({ name: '封盖', duration: 1.5, tracks: {} }), {
    takeoff: 0.3,
    landing: 1.1,
    lead: 'left',
    scale: actor.scale,
  });
  const center = (time: number) => rig.centerOfMass(rig.sample(jump, time, actor))[1];
  const high = center(0.7);
  expect(high - (center(0.3) + center(1.1)) / 2).toBeCloseTo(78.4, 1);
  expect(rig.inspect(jump, { actor }).issues).toEqual([]);
  expect(center(0.7)).toBe(high);
});

it('无球跑动随路线转髋，减速换成双支撑，冲刺收步后回看不漂移', () => {
  const action = rig.locomotion(
    rig.resolve({
      name: '绕出接应',
      duration: 6.8,
      tracks: {
        root: [
          [0, [0, 0, 0], 'linear'],
          [1.95, [0, 0, 410], 'linear'],
          [2.5, [0, 0, 486], 'linear'],
          [3.5, [0, 0, 565], 'linear'],
          [4.35, [0, 0, 626], 'linear'],
          [4.95, [15, 0, 680], 'linear'],
          [5.42, [65, 0, 735], 'linear'],
          [6.03, [190, 0, 780], 'linear'],
          [6.8, [360, 0, 780], 'linear'],
        ],
      },
    }),
    { gait: 'run', balance: true },
  );
  const last = rig.sample(action, action.duration);
  expect(last.left.grounded && last.right.grounded).toBe(true);
  expect(last.yaw).toBeCloseTo(Math.PI / 2);
  expect(rig.sample(action, 1).yaw).toBeCloseTo(0);
  const walk = Array.from({ length: 96 }, (_, i) => rig.sample(action, 2.6 + i / 60));
  expect(walk.every((p) => p.left.grounded || p.right.grounded)).toBe(true);
  expect(walk.some((p) => p.left.grounded && p.right.grounded)).toBe(true);
  expect(inspectActrigMotion(action)).toEqual([]);
  expect(rig.sample(action, action.duration)).toEqual(last);
});

it('临时编排的动作按实际采样收集，修正后的动作与回放相互隔离', () => {
  const sliding = rig.resolve({
    name: '接球换步',
    duration: 1,
    tracks: {
      root: [[0, [0, -10, 0]]],
      leftFoot: [
        [0, [12, 0, 0]],
        [1, [12, 0, 16]],
      ],
    },
  });
  const scan = createActrigScan(undefined);
  const character = rig.defineCharacter({ top: 'long', number: 23, shirt: '#274475' });
  const actor = { character, scale: 1.07 };
  const pose = scan.toolkit.sample(sliding, 0, actor);
  scan.toolkit.sample(rig.resolve(sliding), 0.5, actor);
  expect(pose.character).toBe(character);
  expect(scan.finish().filter((x) => x.code === 'FOOT_SLIDE')).toHaveLength(1);
  const corrected = createActrigScan(sliding);
  const fixed = corrected.toolkit.plantFeet(sliding);
  corrected.toolkit.sample(fixed, 0.5, actor);
  // 冲刺蹲姿的双手仍靠近大腿，锁脚只应移除滑步提示。
  expect(corrected.finish().map((x) => x.code)).toEqual(['HAND_IN_LEG', 'HAND_IN_LEG']);
  expect(
    rig.projectPoint(
      pose.pelvis,
      { width: 640, height: 360 },
      { center: pose.pelvis, angle: 42, elevation: 14 },
    ),
  ).toMatchObject({ x: 320, y: 180 });
  expect(inspectActrigMotion(sliding).map((x) => x.code)).toContain('FOOT_SLIDE');
});
it('未触发采样时仍检查显式动作，超出动态扫描上限有提示', () => {
  expect(() => createActrigScan('不存在')).toThrow('未知动作');
  const scan = createActrigScan(undefined);
  for (let index = 0; index < 8; index++) {
    const m = rig.resolve({ name: '原地' + index, duration: 0.2, tracks: {} });
    scan.toolkit.sample(m, 0.1);
  }
  scan.toolkit.sample(rig.resolve({ name: '原地0', duration: 0.2, tracks: {} }), 0.1);
  expect(scan.finish().map((x) => x.code)).not.toContain('ACTRIG_SCAN_SKIPPED');
  scan.toolkit.sample(rig.resolve('转身回望'), 0.1);
  expect(scan.finish().map((x) => x.code)).toContain('ACTRIG_SCAN_SKIPPED');
});
