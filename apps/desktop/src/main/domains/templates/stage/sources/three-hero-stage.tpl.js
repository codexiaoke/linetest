export function setup(env) {
  const { THREE, scene, camera, theme, props } = env;
  const accentColor = (props && typeof props.accentColor === 'string' && props.accentColor) || theme.accent;
  const shape = (props && typeof props.geometry === 'string' && props.geometry) || 'rounded_box';
  scene.background = new THREE.Color(theme.background);
  const key = new THREE.DirectionalLight(0xfff5e7, 3.5);
  key.position.set(3, 4, 5);
  const rim = new THREE.DirectionalLight(accentColor, 5);
  rim.position.set(-3, 2, -3);
  scene.add(key, rim, new THREE.AmbientLight(theme.foreground, 0.8));

  const geom =
    shape === 'torus'
      ? new THREE.TorusKnotGeometry(0.88, 0.24, 96, 20)
      : shape === 'icosahedron'
        ? new THREE.IcosahedronGeometry(1.12, 0)
        : shape === 'octahedron'
          ? new THREE.OctahedronGeometry(1.18, 0)
          : new env.addons.RoundedBoxGeometry(1.45, 1.45, 1.45, 5, 0.16);
  const core = new THREE.Mesh(
    geom,
    new THREE.MeshStandardMaterial({ color: theme.foreground, metalness: 0.68, roughness: 0.28 })
  );
  const rings = [1.35, 1.62].map((radius, i) => new THREE.Mesh(
    new THREE.TorusGeometry(radius, i ? 0.013 : 0.021, 12, 112),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(i ? theme.foreground : accentColor).multiplyScalar(1.6) })
  ));
  scene.add(core, ...rings);

  // 只在准备时采样，任意顺序抽帧都复用同一片星尘。
  const rng = env.motion.createRng('hero-stars');
  const positions = [];
  for (let i = 0; i < 320; i++) positions.push(rng.range(-9, 9), rng.range(-6, 6), rng.range(-8, -2));
  const dust = new THREE.BufferGeometry();
  dust.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  scene.add(new THREE.Points(dust, new THREE.PointsMaterial({
    color: accentColor, size: 0.023, transparent: true, opacity: 0.65
  })));
  const composer = env.createComposer(scene, camera, { bloom: { strength: 0.58, radius: 0.42, threshold: 0.22 } });
  return { core, rings, composer };
}

export function renderFrame(ctx, state) {
  const { progress, motion, camera } = ctx;
  const angle = progress * Math.PI;
  const enter = motion.ease('easeOutCubic', motion.segment(progress, 0, 0.24));
  state.core.scale.setScalar(motion.lerp(0.18, 1, enter));
  state.core.rotation.set(0.42 + angle * 0.13, angle * 1.35, 0.18);
  state.rings[0].rotation.set(0.9, 0.3 + angle, 0.18);
  state.rings[1].rotation.set(-0.82, 0.5 - angle, 0.32);
  const radius = (5.4 - 0.55 * Math.sin(angle)) / Math.min(1, camera.aspect);
  const arc = motion.lerp(-0.18, 0.22, progress);
  camera.position.set(radius * Math.sin(arc), 0.48, radius * Math.cos(arc));
  camera.lookAt(0, 0, 0);
  state.composer.render();
}

export function dispose(state) {
  // 宿主释放场景和合成器，Bloom 等通道单独持有的渲染目标由模板释放。
  for (const pass of state.composer.passes) pass.dispose();
}
