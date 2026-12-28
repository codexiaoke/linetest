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

- 内置动作和秒数。低头侧望 3.8、俯身鞠躬 2.2、前掌转身 2.45、双手端盘 5.3、左右直拳 2.6、抱臂侧望 4.6、挥手致意 2.8、揉揉后颈 4.4、提膝前踢 2.8、握拳展掌 3.2、穿上外套 5.8、系安全带 4.3、背后伸手 3.6、腾空转体·重心版 2.6、起跳封盖·重心版 2.5、转身回望 4.8、过肩投掷 3.2、迈步挥手 5.84、连续走四步 3.2、防守滑步 3.6、过顶舒展 7.1。旧名「腾空转体」「起跳封盖」保留历史轨道并会提示腾空偏差，新片用重心版。
- 采样以秒计，超出区间保持端点。希望刚好铺满整段时用 `ctx.progress * action.duration`。不要按上一帧累加。真人转身要动骨盆、肩和脚，单改相机角度只会改变观察方向。
- `sample(action, 秒数, {origin:[x,y,z],heading:0,scale:1})` 可排多人站位。世界坐标单位为厘米，X 向画面右、Y 向上、Z 朝镜头。把所有姿势一次传给 `drawActors` 才能正确遮挡。可以读 `pose.right.wrist`、`pose.left.fingers` 等世界坐标自行绘制。
- `drawActors` 默认透明，`heightCm` 越大人物越小，起跳留足头顶空间。`angle` 是镜头水平角度，`center:[0,90,0]` 指定取景中心，`background:'court'` 自带球场并覆盖底图。`bones:true` 只用于检查。用 `preview_canvas` 看关键姿势和接缝，确认手脚没出画、脚没有滑动。

## 跑步、跟防和接球

在 `setup` 里先用 `rig = env.motion.actrig` 解析骨盆路径，再调用 `rig.locomotion` 一次生成普通轨道。跑步需要前掌蹬地、短暂腾空和屈膝承重。不要在每帧平移人物原点。横移跟防用 `gait: 'shuffle'`，面向对手，保持至少一脚支撑。开启 `balance: true` 后，前进时省略 `yaw` 就会沿路径转髋。需要面向特定方向再手写 `yaw`。未开启时默认朝起终点连线方向。

```js
const path = rig.resolve({
  name: '切入',
  duration: 2,
  tracks: {
    root: [
      [0, [0, 0, 0], 'linear'],
      [2, [300, 0, 0]],
    ],
  },
});
const run = rig.locomotion(path, { gait: 'run', first: 'right', balance: true });
```

- 原有手腕轨道默认保留，另一侧自动摆臂。用 `swing: 'both'` 接管双臂，`'none'` 保留原动作，也可指定 `'left'` 或 `'right'`。传 `start` 和 `end` 只处理连续移动的地面段，边界选在落脚点，跳跃段单独调用 `jump`。可选 `steps` 是区间内部交替落脚的绝对秒数数组，不含首尾，相邻时刻至少隔 0.12 秒。不指定时按路程和时间排步。用 `rig.inspect(run)` 复查。
- 篮球在每帧只有一个世界球心。先按原姿势和传球轨迹求出 `ball = { center: [x, y, z], radius: 12 }`，单位为世界厘米。让两手腕从球的两侧接近，再调用 `rig.gripBall(pose, { ...ball, left: 1, right: 1 })` 贴合肘腕和手指。权重从 0 到 1，运球只给触球手，接球渐入、传出渐退。快速接放球可用 `anchor` 指定随手移动的握姿参考球心，接触时让它与 `center` 重合。始终用真实球心做过渡避碰，松手后手腕不用追球。检查返回姿势的 `issues`。传球、避碰仍由镜头编排。
- 先画球，再以相同球心、半径和镜头调用 `ctx.drawActors(poses, { heightCm, center, ball })`。球面会挡住远侧手指，近侧手指可见。不要再把球盖回人物上方。抽看换手、收球、出手与落脚前后连续数帧。

## 起跳、落地和变向

- 无球接应可沿一条路径从跑步减速到走步。用 `gait: 'run'` 和 `balance: true`，自动调整步频、双脚支撑、膝髋屈伸和摆臂，冲刺结束缩短末步。急转前给一小段减速距离，避免全速折直角。检查 `SUPPORT_OFFSET` 提示时先看落脚前后的连续帧。重新生成旧动作时，去掉原来叠加的手工抬髋补偿，防止腿被拉直或离地。
- 整段自动生成且未指定手腕时，默认随速度前倾，省略 `look` 和 `twist` 可让目光和胸口提前转向。要盯球就手写这两条轨道。局部替换或手腕已编排时保留上身表演，横移防守用 `shuffle`。
- 双脚跳跃先编排落点与上肢，再在 `setup` 调用 `const action = rig.jump(rig.resolve({ name: '争球', duration: 1.6, tracks: {} }), { takeoff: 0.4, landing: 1.04, lead: 'right', scale: 1 })`。起落前后各留 0.32 秒，最少 0.15 秒。腾空 0.18 到 1.05 秒，等高起落时跳高约为 122.5 × 腾空秒数² 厘米。已有脚轨时两脚在起落点都要踩实。已有手腕动作保留，未指定的手自动摆臂。用相同体型采样和检查。
- 在 `renderFrame` 中可用 `rig.centerOfMass(pose)` 查看全身估计重心。若 `rig.inspect(action, { actor: { scale: 1 } })` 提示 `FLIGHT_DRIFT`，检查起落时长。慢镜头应统一重映射人物、道具和音效。运动中的持球、碰撞与多人配合仍需检查实际画面。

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
