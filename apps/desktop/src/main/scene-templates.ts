import { SCENE_TEMPLATE_CATALOG, type SceneTemplateId } from '@linetest/contracts';

const hero = `export function setup(env) {
  const { THREE, scene, camera, theme } = env;
  scene.background = new THREE.Color(theme.background);
  const key = new THREE.DirectionalLight(0xfff5e7, 3.5);
  key.position.set(3, 4, 5);
  const rim = new THREE.DirectionalLight(theme.accent, 5);
  rim.position.set(-3, 2, -3);
  scene.add(key, rim, new THREE.AmbientLight(theme.foreground, 0.8));

  const core = new THREE.Mesh(
    new env.addons.RoundedBoxGeometry(1.45, 1.45, 1.45, 5, 0.16),
    new THREE.MeshStandardMaterial({ color: theme.foreground, metalness: 0.68, roughness: 0.28 })
  );
  const rings = [1.35, 1.62].map((radius, i) => new THREE.Mesh(
    new THREE.TorusGeometry(radius, i ? 0.013 : 0.021, 12, 112),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(i ? theme.foreground : theme.accent).multiplyScalar(1.6) })
  ));
  scene.add(core, ...rings);

  // 只在准备时采样，任意顺序抽帧都复用同一片星尘。
  const rng = env.motion.createRng('hero-stars');
  const positions = [];
  for (let i = 0; i < 320; i++) positions.push(rng.range(-9, 9), rng.range(-6, 6), rng.range(-8, -2));
  const dust = new THREE.BufferGeometry();
  dust.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  scene.add(new THREE.Points(dust, new THREE.PointsMaterial({
    color: theme.accent, size: 0.023, transparent: true, opacity: 0.65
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
`;

const blueprint = `export function renderFrame(ctx) {
  const { ctx2d: pen, width, height, progress, motion, theme, props } = ctx;
  ctx.clear(theme.background);
  const size = Math.min(width, height);
  const step = size / 28;
  const line = (ax, ay, bx, by) => {
    pen.beginPath();
    pen.moveTo(ax, ay);
    pen.lineTo(bx, by);
    pen.stroke();
  };
  pen.save();
  pen.lineWidth = size / 1000;
  for (let i = 0; i * step < Math.max(width, height); i++) {
    pen.strokeStyle = motion.withAlpha(theme.accent, i % 4 === 0 ? 0.28 : 0.11);
    if (i * step < width) line(i * step, 0, i * step, height);
    if (i * step < height) line(0, i * step, width, i * step);
  }
  pen.strokeStyle = theme.accent;
  for (const x of [width * 0.06, width * 0.94]) {
    for (const y of [height * 0.06, height * 0.94]) {
      line(x - step / 3, y, x + step / 3, y);
      line(x, y - step / 3, x, y + step / 3);
    }
  }

  const angle = progress * Math.PI * 2;
  const projection = { fov: size * 0.98, distance: 4.6, cx: width / 2, cy: height * 0.46,
    rotY: angle * 0.6, rotX: 0.33, rotZ: -0.16 };
  const project = (x, y, z) => motion.project3D(x, y, z, projection);
  const top = project(0, 1.25, 0);
  const bottom = project(0, -1.25, 0);
  const equator = [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([x, z]) => project(x, 0, z));
  pen.lineWidth = size / 420;
  for (let i = 0; i < 4; i++) {
    const point = equator[i];
    const next = equator[(i + 1) % 4];
    pen.strokeStyle = motion.withAlpha(theme.accent, point.depth > projection.distance ? 0.55 : 1);
    for (const end of [top, bottom, next]) line(point.x, point.y, end.x, end.y);
  }
  for (let i = 0; i < 64; i++) {
    const phase = angle + i * Math.PI / 32;
    const p = project(1.65 * Math.cos(phase), 0.3 * Math.sin(phase), 1.65 * Math.sin(phase));
    pen.fillStyle = motion.withAlpha(theme.foreground, 0.3 + (i % 16) / 24);
    pen.beginPath();
    pen.arc(p.x, p.y, p.scale * (i % 16 === 0 ? 0.028 : 0.009), 0, Math.PI * 2);
    pen.fill();
  }
  pen.textAlign = 'left';
  pen.fillStyle = theme.accent;
  pen.font = '600 ' + size * 0.024 + 'px monospace';
  pen.fillText('FIG. 01 · STAGE', width * 0.09, height * 0.12);
  pen.textAlign = 'center';
  pen.fillStyle = theme.foreground;
  pen.font = '700 ' + size * 0.066 + 'px ' + theme.fontFamily;
  pen.fillText(String(props.title ?? ''), width / 2, height * 0.83, width * 0.82);
  pen.font = size * 0.029 + 'px ' + theme.fontFamily;
  pen.fillText(String(props.subtitle ?? ''), width / 2, height * 0.9, width * 0.82);
  pen.restore();
}
`;

/** 从公共目录取运行时和时长，每次插入独立源码与可持久化的默认参数。 */
export function buildSceneTemplate(templateId: SceneTemplateId) {
  const meta = SCENE_TEMPLATE_CATALOG.find((entry) => entry.id === templateId);
  if (!meta) throw new Error('未知舞台模板：' + templateId);
  const defaultProps: Record<string, string> =
    templateId === 'canvas_blueprint_orbit'
      ? { title: '轨道结构', subtitle: '八面体投影研究' }
      : {};
  return { meta, code: templateId === 'three_hero_stage' ? hero : blueprint, defaultProps };
}
