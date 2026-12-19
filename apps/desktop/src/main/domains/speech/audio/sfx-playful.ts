import type { Voices } from './sfx-voices.js';
/** 各声部的入点、频率和余音独立编排，预设时长由共享目录统一裁定。 */
export const playfulScores = {
  boing: (v: Voices) => {
    v.glide(0, 0.693, [190, 328], { wobble: 0.71, speed: 11 });
    v.tap(0, 139, 0.027);
  },
  oops: (v: Voices) => {
    v.notes('reed', 0.199, [466, 370, 294, 220]);
  },
  question: (v: Voices) => {
    v.glide(0.006, 0.116, [523, 470]);
    v.glide(0.116, 0.241, [471, 1046], { power: 1.3 });
  },
  surprise: (v: Voices) => {
    v.tap(0.012, 318, 0.046);
    v.glide(0.01, 0.184, [330, 1320]);
    v.notes('glass', 0.05, [988, 1319], 0.17);
  },
  bounce: (v: Voices) => {
    [0, 0.399, 0.682, 0.888, 1.033, 1.134].forEach((s, i) =>
      v.tap(s, 136 + i * 29, 0.067 - i * 0.009, 0.62 - i * 0.085),
    );
  },
  giggle: (v: Voices) => {
    v.notes('reed', 0.14, [782, 900, 720]);
  },
  sneak: (v: Voices) => {
    v.notes('wood', 0.199, [207, 246, 277, 329, 369]);
  },
  fail: (v: Voices) => {
    v.notes('chip', 0.157, [494, 349, 261, 196, 123]);
  },
  level_up: (v: Voices) => {
    v.notes('chip', 0.074, [523, 659, 784, 1047, 0, 784, 1047, 1319, 1568]);
  },
  score: (v: Voices) => {
    v.notes('chip', 0.068, [988, 1318, 1976]);
  },
  wrong: (v: Voices) => {
    v.glide(0, 0.264, [162, 151], { gate: 95 });
    v.glide(0.33, 0.27, [158, 149], { gate: 94 });
  },
  quiz: (v: Voices) => {
    v.notes('bell', 0.107, [698, 988]);
  },
  stumble: (v: Voices) => {
    v.glide(0, 0.322, [830, 125], { wobble: 0.163 });
    v.tap(0.33, 118, 0.068);
    v.tap(0.447, 278, 0.033);
  },
  whistle: (v: Voices) => {
    v.glide(0.003, 0.62, [539, 1793], { power: 0.67, wobble: 0.033 });
  },
  sink: (v: Voices) => {
    v.glide(0.006, 0.91, [1350, 233], { wobble: 0.12, speed: 11, power: 1.47 });
  },
  bubbles: (v: Voices) => {
    [0, 0.123, 0.221, 0.429, 0.513, 0.69].forEach((s, i) =>
      v.glide(s, 0.126, [256 + i * 53, 653 + i * 110], { power: 0.56 }),
    );
  },
  sparkle: (v: Voices) => {
    v.notes('glass', 0.073, [988, 1318, 1661, 1480, 1976, 2217, 2637, 1976]);
  },
  reveal_box: (v: Voices) => {
    v.tap(0, 229);
    v.pass(0.03, 0.415, [463, 2343]);
    v.notes('bell', 0.076, [523, 659, 784, 1047], 0.319);
  },
  hurry: (v: Voices) => {
    [0, 0.241, 0.441, 0.606, 0.734, 0.839, 0.92, 0.987].forEach((s, i) =>
      v.tap(s, 593 + i * 86, 0.031),
    );
  },
  awkward: (v: Voices) => {
    v.notes('wood', 0.58, [335, 297]);
  },
  confetti: (v: Voices) => {
    v.hit(0.027, 132, 0.326);
    v.pass(0.029, 0.846, [1106, 5737], 0.09);
    v.notes('wood', 0.056, [1380, 2110, 1421, 2810, 1098, 740, 600, 497], 0.175);
  },
  tiptoe: (v: Voices) => {
    v.notes('wood', 0.064, [197, 294, 220, 330, 247, 370, 262, 392]);
    v.glide(0.436, 0.185, [295, 829]);
  },
  twinkle: (v: Voices) => {
    v.notes('glass', 0.079, [1175, 1760, 2349]);
  },
  bowl: (v: Voices) => {
    (
      [
        [0.008, 928, 0.49],
        [0.266, 773, 0.74],
      ] as const
    ).forEach(([s, hz, a]) => {
      v.ring(
        s,
        hz,
        [
          [1, a, 0.29],
          [1.0063, a * 0.51, 0.24],
          [1.619, a * 0.24, 0.14],
          [2.76, a * 0.28, 0.109],
          [4.14, a * 0.131, 0.072],
          [6.297, a * 0.106, 0.027],
        ],
        0.00085,
      );
      v.ring(s + 0.002, 232, [
        [1, 0.36, 0.032],
        [2.63, 0.18, 0.014],
      ]);
      v.air(s, 0.11, 0.29, {
        hz: (u) => 3100 - 2300 * u,
        shape: (t) => (1 - Math.exp(-t / 0.0003)) * Math.exp(-t / 0.0052),
      });
    });
  },
};
