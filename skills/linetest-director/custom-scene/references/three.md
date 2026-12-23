# Three.js 代码配方

可直接提交的 JavaScript 场景文件，按画幅实际宽高布局。颜色取自 `ctx.theme`，先按画面方案设好作品主题，见 `styles.md`。

## Three.js：PBR 架构节点、推进运镜与 Bloom

三节点在横屏沿水平轴排列，竖屏改纵列。光沿连线推进，转场可用低强度 Bloom 点亮目标节点。解释标签来自单独字幕或叠加轨。

```js
function setup(env) {
  const { THREE, addons, scene, camera, theme, createComposer, width, height } = env;
  const portrait = width < height;
  const step = portrait ? 1.24 : 1.42;
  scene.background = new THREE.Color(theme.background);
  const key = new THREE.DirectionalLight(0xffffff, 2.5);
  key.position.set(3, 5, 4);
  const rim = new THREE.DirectionalLight(theme.accent, 2.0);
  rim.position.set(-3, -1, -3);
  scene.add(key, rim, new THREE.HemisphereLight(0xffffff, 0x36405a, 0.8));
  const geometry = new addons.RoundedBoxGeometry(0.78, 0.78, 0.68, 4, 0.14);
  const nodes = [-1, 0, 1].map((i) => {
    const material = new THREE.MeshStandardMaterial({
      color: theme.accent,
      emissive: theme.accent,
      emissiveIntensity: 0.16,
      metalness: 0.38,
      roughness: 0.3,
    });
    const node = new THREE.Mesh(geometry, material);
    node.position.set(portrait ? 0 : i * step, (portrait ? -i * step : 0) + 0.36, 0);
    scene.add(node);
    return node;
  });
  const points = nodes.map((node) => node.position.clone().setZ(-0.2));
  const edge = new THREE.BufferGeometry().setFromPoints(points);
  scene.add(new THREE.Line(edge, new THREE.LineBasicMaterial({ color: theme.accent })));
  const signal = new THREE.Mesh(
    new THREE.SphereGeometry(0.075, 16, 12),
    new THREE.MeshBasicMaterial({ color: theme.foreground }),
  );
  scene.add(signal);
  const composer = createComposer(scene, camera, {
    bloom: { strength: 0.38, radius: 0.32, threshold: 0.62 },
  });
  return { nodes, signal, composer };
}
function renderFrame(ctx, state) {
  const { camera, width, height, progress, motion } = ctx;
  const portrait = width < height;
  const p = motion.ease('easeInOutCubic', motion.segment(progress, 0.12, 0.86));
  const [first, , last] = state.nodes;
  state.signal.position.lerpVectors(first.position, last.position, p);
  state.signal.position.z = 0.49;
  state.nodes.forEach((node, i) => {
    const focus = 1 - motion.clamp(Math.abs(p * 2 - i), 0, 1);
    node.material.emissiveIntensity = 0.16 + 0.62 * focus;
    node.rotation.set(0.16, motion.lerp(-0.22, 0.24, p), 0);
  });
  camera.position.set(
    motion.lerp(0.55, 0.04, p),
    motion.lerp(0.7, 0.2, p),
    motion.lerp(6.7, portrait ? 6.05 : 5.3, p),
  );
  camera.lookAt(0, portrait ? 0.08 : 0, 0);
  // 固定后处理时间步，确保重复抽取同一帧时效果一致。
  state.composer.render(0);
}
```
