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

it('参数化人体、动作重定向与负重惯量按真实比例求值，resolve 支持按演员适配串联', () => {
  const tall = rig.defineHuman({
    heightCm: 205,
    weightKg: 95,
    proportions: { legRatio: 0.52 },
    character: { top: 'tee', bottom: 'pants', shirt: '#1a6b63' },
  });
  const child = rig.defineHuman({
    heightCm: 120,
    weightKg: 26,
    proportions: { legRatio: 0.42 },
    character: { top: 'tee', bottom: 'shorts', shirt: '#34668c' },
  });
  const stride = rig.resolve({
    name: '迈步',
    duration: 1,
    tracks: {
      root: [
        [0, [0, 0, 0]],
        [1, [0, 0, 60]],
      ],
    },
  });
  const retargeted = rig.retargetMotion(stride, child, { from: tall, space: 'relative' });
  const pose = rig.sample(retargeted, 0.5, child);
  const cupCenter: [number, number, number] = [
    pose.right.wrist[0],
    pose.right.wrist[1] + 5,
    pose.right.wrist[2] + 6,
  ];
  const emptyMass = rig.massProperties(pose);
  const loadedMass = rig.massProperties(pose, { position: cupCenter, weightKg: 0.4 });
  expect(emptyMass.weightKg).toBeCloseTo(26, 2);
  expect(loadedMass.weightKg).toBeCloseTo(26.4, 2);
  expect(rig.distanceCm(emptyMass.centerCm, loadedMass.centerCm)).toBeGreaterThan(0);
  const combo = rig.resolve(['挥手致意', '转身回望'], { actor: child, transition: 0.3 });
  expect(combo.duration).toBeCloseTo(7.9, 2);
  expect(rig.sample(combo, 1.5, child).measurements?.heightCm).toBe(120);
});

it('动态扫描保留 human 比例区分不同身高，并汇总 gripCup 穿杯与不可达诊断', () => {
  const tall = rig.defineHuman({ heightCm: 205, weightKg: 95, proportions: { legRatio: 0.52 } });
  const child = rig.defineHuman({ heightCm: 120, weightKg: 26, proportions: { legRatio: 0.42 } });
  // 固定脚锚点对 205 cm 可达，对 120 cm 短腿不可达，验证扫描不会因同一轨道被误去重。
  const split = rig.resolve({
    name: '大步跨站',
    duration: 0.6,
    tracks: {
      leftFoot: [[0, [12, 0, 48]]],
      rightFoot: [[0, [-12, 0, -48]]],
    },
  });
  const scan = createActrigScan(undefined);
  scan.toolkit.sample(split, 0.3, tall);
  scan.toolkit.sample(split, 0.3, child);
  expect(scan.finish().some((item) => item.code === 'OUT_OF_REACH')).toBe(true);

  const cupBase = rig.resolve({
    name: '取杯',
    duration: 1,
    tracks: { rightWrist: [[0, [-18, -32, 35]]] },
  });
  const cleanScan = createActrigScan(undefined);
  const basePose = cleanScan.toolkit.sample(cupBase, 0.4, tall);
  const sc = basePose.scale;
  const held = cleanScan.toolkit.gripCup(basePose, {
    center: [-22 * sc, 118 * sc, 34 * sc],
    radius: 4 * sc,
    height: 12 * sc,
    side: 'right',
    weight: 0.6,
  });
  expect(held.issues).toEqual([]);
  expect(cleanScan.finish()).toEqual([]);

  const badScan = createActrigScan(undefined);
  const badPose = badScan.toolkit.sample(cupBase, 0.4, tall);
  badScan.toolkit.gripCup(badPose, {
    center: [-220, 120, 30],
    radius: 4,
    height: 12,
    side: 'right',
    weight: 1,
  });
  badScan.toolkit.gripCup(badPose, {
    center: [...badPose.right.wrist],
    radius: 5,
    height: 14,
    side: 'right',
    weight: 0.05,
  });
  const badCodes = badScan.finish().map((item) => item.code);
  expect(badCodes).toContain('OUT_OF_REACH');
  expect(badCodes).toContain('CUP_PENETRATION');
});

it('0.7.5 平衡跑支持停顿转身、174° 发卡弯、长等待稳站高与快速原地转身', () => {
  const std = rig.defineHuman({ heightCm: 175, weightKg: 68 });
  const short = rig.defineHuman({ heightCm: 120, weightKg: 25, proportions: { legRatio: 0.42 } });

  const pauseTurn = rig.locomotion(
    rig.resolve({
      name: '停顿折返',
      duration: 3,
      tracks: {
        root: [
          [0, [0, 0, 0]],
          [1, [0, 0, 220]],
          [2, [0, 0, 220]],
          [3, [0, 0, 0]],
        ],
      },
    }),
    { actor: std, gait: 'run', balance: true },
  );
  expect(rig.inspect(pauseTurn, { actor: std }).ok).toBe(true);

  const rad = (174 * Math.PI) / 180;
  const hairpin = rig.locomotion(
    rig.resolve({
      name: '发卡弯',
      duration: 2,
      tracks: {
        root: [
          [0, [0, 0, 0]],
          [1, [0, 0, 220]],
          [2, [Math.sin(rad) * 220, 0, 220 + Math.cos(rad) * 220]],
        ],
      },
    }),
    { actor: short, gait: 'run', balance: true, first: 'left' },
  );
  expect(rig.inspect(hairpin, { actor: short }).ok).toBe(true);

  const longWait = rig.locomotion(
    rig.resolve({
      name: '长等待',
      duration: 7,
      tracks: {
        root: [
          [0, [0, 0, 0]],
          [3, [0, 0, 0]],
          [4, [0, 0, 180]],
          [7, [0, 0, 180]],
        ],
      },
    }),
    { actor: std, gait: 'run', balance: true },
  );
  const y0 = rig.sample(longWait, 0, std).pelvis[1];
  expect(Math.abs(rig.sample(longWait, 2.4, std).pelvis[1] - y0)).toBeLessThan(0.01);
  expect(Math.abs(rig.sample(longWait, 6.8, std).pelvis[1] - y0)).toBeLessThan(0.01);

  const fastTurn = rig.locomotion(
    rig.resolve({
      name: '快转身',
      duration: 0.5,
      tracks: {
        root: [
          [0, [0, 0, 0], 'linear'],
          [0.5, [0, 0, 0]],
        ],
        yaw: [
          [0, 0, 'linear'],
          [0.5, 180],
        ],
      },
    }),
    { actor: std, gait: 'run', balance: true },
  );
  expect(rig.inspect(fastTurn, { actor: std }).ok).toBe(true);

  expect(() =>
    rig.locomotion(
      rig.resolve({
        name: '超限转身',
        duration: 0.25,
        tracks: {
          root: [
            [0, [0, 0, 0], 'linear'],
            [0.25, [0, 0, 0]],
          ],
          yaw: [
            [0, 0, 'linear'],
            [0.25, 180],
          ],
        },
      }),
      { actor: std, gait: 'run', balance: true },
    ),
  ).toThrow('原地转身过快');
});
