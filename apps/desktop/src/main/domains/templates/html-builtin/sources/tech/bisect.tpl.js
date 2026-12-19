// 有序数组 1..15。闭区间每轮排除已比较的中点，实际命中即停。
function comparisons(target) {
  const steps = [];
  let lo = 1,
    hi = 15;
  while (lo <= hi) {
    const m = Math.floor((lo + hi) / 2);
    steps.push({ lo, hi, m });
    if (m === target) break;
    if (m < target) lo = m + 1;
    else hi = m - 1;
  }
  return steps;
}

function layout(ctx, g) {
  const { fg, bg, key, mid, p } = phase(ctx);
  const target = ctx.props.target;
  if (!Number.isInteger(target) || target < 1 || target > 15)
    throw new Error('查找目标须为 1 到 15 的整数');
  const steps = comparisons(target);
  const n = Math.min(steps.length - 1, Math.floor((p * steps.length) / 0.87));
  const { lo, hi, m } = steps[n];
  const done = m === target;
  const current = Math.min(1, ((p * steps.length) / 0.87 - n) * 3);
  const digits = repeat(15, (i) => {
    const v = i + 1,
      active = v === m;
    const alive = done ? active : v >= lo && v <= hi;
    const ink = active ? bg : alive ? fg : ctx.motion.mixHex(bg, fg, 0.35);
    const plate = shape([0, 0, 153, 130], 8, active ? key : alive ? mid : bg, {
      line: alive ? bg : mid,
    });
    const number = glyph(v, [76, 64, 140, 64], ink, { anchor: 'middle', mono: true });
    const strike = alive ? '' : stroke('M37 98L115 33', ink, 3);
    return at(
      7 + 167 * (i % 5),
      113 + Math.floor(i / 5) * 144 - (active ? 10 * current : 0),
      plate + number + strike,
    );
  });
  const heading =
    glyph('目标  ' + target, [7, 41, 370, 54], fg, { anchor: 'start' }) +
    glyph('第 ' + (n + 1) + ' 次比较', [824, 42, 378, 38], fg, { anchor: 'end' });
  const result = glyph(
    done
      ? '找到目标 ' + target
      : m + (m < target ? ' < ' : ' > ') + target + '   ' + (m < target ? '向后找' : '向前找'),
    [418, 610, 810, 56],
    fg,
  );
  const art = repeat(28, (i) =>
    stroke(
      `M0 ${g.h - 60 - i * 10} Q${g.w * 0.67} ${g.h - 810 + i * 22} ${g.w} ${g.h - 80 - i * 15}`,
      key,
      3,
      0.15,
    ),
  );
  const icon = dot(23, 23, 21, key) + dot(23, 23, 14, bg) + stroke('M39 39L52 52', key, 8);
  return lesson(ctx, g, heading + digits + result, { background: art, emblem: icon });
}
