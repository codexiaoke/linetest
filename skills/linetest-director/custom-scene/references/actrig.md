# 人物全身动作

用 `write_scene` 的 `runtime: "canvas2d"`。ActRig 是宿主内置的人体骨架和运动服角色，能处理关节、手指、重心和前后遮挡。不需要 import、安装依赖或访问 DOM。角色造型固定，衣服、道具和环境请按需求区分。端盘等动作仅提供姿态。

## 先编排，再画

例子里 `props` 传 `{"actrig":["挥手致意","转身回望"]}`，`durationSec` 传 7.9。每段之间自动过渡 0.3 秒，继承落脚位置和朝向。单段直接传名字。用下面的模块作为起点。

```js
export function setup(env) {
  return env.motion.actrig.resolve(env.props.actrig);
}

export function renderFrame(ctx, action) {
  ctx.clear('#ffe2bf');
  // 先通过 ctx.ctx2d 画环境，再叠加人物。正面默认地面位于画高的 89%。
  const pose = ctx.motion.actrig.sample(action, ctx.timeSec);
  ctx.drawActors([pose], { heightCm: 230 });
}
```

- 内置动作和秒数。低头侧望 3.8、俯身鞠躬 2.2、前掌转身 2.45、双手端盘 5.3、左右直拳 2.6、抱臂侧望 4.6、挥手致意 2.8、揉揉后颈 4.4、提膝前踢 2.8、握拳展掌 3.2、穿上外套 5.8、系安全带 4.3、背后伸手 3.6、腾空转体 2.6、起跳封盖 2.5、转身回望 4.8、过肩投掷 3.2、迈步挥手 5.84、连续走四步 3.2、防守滑步 3.6、过顶舒展 7.1。
- 采样以秒计，超出区间保持端点。希望刚好铺满整段时用 `ctx.progress * action.duration`。不要按上一帧累加。真人转身要动骨盆、肩和脚，单改相机角度只会改变观察方向。
- `sample(action, 秒数, {origin:[x,y,z],heading:0,scale:1})` 可排多人站位。世界坐标单位为厘米，X 向画面右、Y 向上、Z 朝镜头。把所有姿势一次传给 `drawActors` 才能正确遮挡。可以读 `pose.right.wrist`、`pose.left.fingers` 等世界坐标自行绘制。
- `drawActors` 默认透明，`heightCm` 越大人物越小，起跳留足头顶空间。`angle` 是镜头水平角度，`center:[0,90,0]` 指定取景中心，`background:'court'` 自带球场并覆盖底图。`bones:true` 只用于检查。用 `preview_canvas` 看关键姿势和接缝，确认手脚没出画、脚没有滑动。

## 原创动作

动作库没有时，直接在 `props.actrig` 写下面这样的对象，或把对象混在动作名数组中。无需改绘制代码。每条轨道是按时间严格递增的 `[秒, 值, 可选插值]`。默认平滑，插值也可用 `linear`、`ease` 或 `hold`。

```json
{
  "name": "轻轻颔首",
  "duration": 1.4,
  "tracks": {
    "lean": [
      [0, 0],
      [0.54, 6],
      [1.4, 0]
    ],
    "nod": [
      [0, 0],
      [0.65, 18],
      [1.4, 0]
    ],
    "rightCurl": [
      [0, 0.2],
      [0.65, 0.6],
      [1.4, 0.2]
    ]
  }
}
```

`root` 是骨盆位移，`leftFoot/rightFoot` 是地面锚点，`leftWrist/rightWrist` 是相对同侧肩的三维偏移，随胸腔转动。角度用度数。骨盆 `yaw`，胸腔 `twist`、`lean`，头颈 `look`、`nod`，脚向 `leftFootYaw/rightFootYaw`。手指弯曲为 0 到 1，`rightIndexCurl` 等单指轨道可覆盖整手 `rightCurl`。保持支撑脚稳定，跳跃和伸手前先移重心。提交后查看 `write_scene` 返回的 `diagnostics`，按动作内时间、部位和建议修复。超过 30 秒或 2000 个关键帧会提示未扫描，请分段复核。可在 setup 用 `env.motion.actrig.inspect(action)` 检查 issues 和 warnings，根据 time、target、hint 调整关键帧，避免每帧跑全段检查。
