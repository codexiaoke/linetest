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
  const projection = { fov: size * 0.88, distance: 4.6, cx: width / 2, cy: height * 0.41,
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

const corkboard = `export function renderFrame(ctx) {
  const { ctx2d: pen, width, height, progress, motion, theme, props } = ctx;
  const size = Math.min(width, height);
  const dark = parseInt(theme.background.slice(1, 3), 16) < 120;
  const wallTop = dark ? '#2a221c' : '#e6cfb2';
  const wallBot = dark ? '#1f1813' : '#d2b28b';
  const cork = dark ? '#4d3928' : '#c69e70';
  const wood = dark ? '#38271b' : '#7b5333';
  const desk = dark ? '#3b2b1e' : '#c2925e';
  const ink = '#3b2b1d';

  const bgGrad = pen.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, wallTop);
  bgGrad.addColorStop(0.76, wallBot);
  bgGrad.addColorStop(0.76, desk);
  bgGrad.addColorStop(1, dark ? '#261b12' : '#a87a49');
  pen.fillStyle = bgGrad;
  pen.fillRect(0, 0, width, height);

  // 软木板木框与内板（带轻微颗粒感与顶射灯光晕）。
  const bx = width * 0.06, by = height * 0.05, bw = width * 0.88, bh = height * 0.67;
  pen.save();
  pen.fillStyle = 'rgba(0,0,0,0.22)';
  pen.fillRect(bx + 6, by + 10, bw, bh);
  pen.fillStyle = wood;
  pen.fillRect(bx, by, bw, bh);
  const pad = size * 0.018;
  pen.fillStyle = cork;
  pen.fillRect(bx + pad, by + pad, bw - pad * 2, bh - pad * 2);

  // 顶部三盏柔和射灯光束。
  for (const fx of [0.22, 0.5, 0.78]) {
    const lx = bx + bw * fx;
    const cone = pen.createRadialGradient(lx, by + pad, size * 0.01, lx, by + bh * 0.36, bw * 0.24);
    cone.addColorStop(0, 'rgba(255,244,214,0.24)');
    cone.addColorStop(1, 'rgba(255,244,214,0)');
    pen.fillStyle = cone;
    pen.fillRect(bx + pad, by + pad, bw - pad * 2, bh - pad * 2);
    pen.fillStyle = '#3f2e22';
    pen.fillRect(lx - size * 0.032, by - size * 0.008, size * 0.064, size * 0.016);
  }

  // 左侧笔筒贴纸装饰。
  const cupX = width * 0.075, cupY = height * 0.66, cupW = size * 0.068, cupH = size * 0.11;
  pen.lineWidth = size * 0.006;
  pen.strokeStyle = '#ffffff';
  pen.fillStyle = '#e8dfd2';
  pen.beginPath();
  pen.roundRect(cupX, cupY, cupW, cupH, size * 0.012);
  pen.stroke();
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.003;
  pen.stroke();
  for (const [dx, col, hMul] of [[0.2, '#e05a47', 0.48], [0.5, '#3b82f6', 0.58], [0.76, '#f59e0b', 0.42]]) {
    pen.fillStyle = col;
    pen.fillRect(cupX + cupW * dx - size * 0.006, cupY - cupH * hMul, size * 0.012, cupH * hMul);
  }

  // 顶栏标题贴纸。
  const title = String(props.title ?? '');
  if (title) {
    pen.font = '700 ' + size * 0.042 + 'px ' + theme.fontFamily;
    pen.textAlign = 'center';
    pen.textBaseline = 'middle';
    const tw = Math.min(bw * 0.72, pen.measureText(title).width + size * 0.08);
    const th = size * 0.076;
    const tx = width / 2 - tw / 2, ty = by + size * 0.045;
    pen.fillStyle = '#fffdf8';
    pen.strokeStyle = '#ffffff';
    pen.lineWidth = size * 0.01;
    pen.beginPath();
    pen.roundRect(tx, ty, tw, th, size * 0.018);
    pen.stroke();
    pen.fill();
    pen.strokeStyle = ink;
    pen.lineWidth = size * 0.003;
    pen.stroke();
    pen.fillStyle = ink;
    pen.fillText(title, width / 2, ty + th / 2, tw - size * 0.04);
  }

  // 物理阻尼木质天平跷跷板（依据 props.tilt 确定性摆动收敛）。
  const targetTilt = Math.max(-0.28, Math.min(0.28, Number(props.tilt ?? -0.18)));
  const settle = motion.spring(progress * 1500, { stiffness: 140, damping: 11 });
  const angle = targetTilt * settle + Math.sin(progress * Math.PI * 4) * 0.012;
  const cx = width * 0.5;
  const pivotY = height * 0.48;
  const baseY = height * 0.78;
  const arm = Math.min(width * 0.2, size * 0.3);

  // 底座与立柱（贴纸白边）。
  pen.lineCap = 'round';
  pen.lineJoin = 'round';
  pen.fillStyle = '#8b5e34';
  pen.strokeStyle = '#ffffff';
  pen.lineWidth = size * 0.012;
  pen.beginPath();
  pen.roundRect(cx - size * 0.09, baseY - size * 0.032, size * 0.18, size * 0.032, size * 0.01);
  pen.stroke();
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.0035;
  pen.stroke();

  pen.fillStyle = '#a47141';
  pen.fillRect(cx - size * 0.014, pivotY, size * 0.028, baseY - pivotY - size * 0.028);
  pen.strokeRect(cx - size * 0.014, pivotY, size * 0.028, baseY - pivotY - size * 0.028);

  // 横梁与左右吊盘卡片。
  const lx = cx - Math.cos(angle) * arm, ly = pivotY - Math.sin(angle) * arm;
  const rx = cx + Math.cos(angle) * arm, ry = pivotY + Math.sin(angle) * arm;
  pen.strokeStyle = '#ffffff';
  pen.lineWidth = size * 0.024;
  pen.beginPath();
  pen.moveTo(lx, ly);
  pen.lineTo(rx, ry);
  pen.stroke();
  pen.strokeStyle = '#7b5333';
  pen.lineWidth = size * 0.015;
  pen.stroke();

  const drawPan = (px, py, label, highlightColor) => {
    const panY = py + size * 0.13;
    const panW = size * 0.18;
    pen.strokeStyle = '#6b4c32';
    pen.lineWidth = size * 0.003;
    pen.beginPath();
    pen.moveTo(px, py);
    pen.lineTo(px - panW * 0.42, panY);
    pen.moveTo(px, py);
    pen.lineTo(px + panW * 0.42, panY);
    pen.stroke();
    pen.fillStyle = '#c89b68';
    pen.beginPath();
    pen.roundRect(px - panW * 0.5, panY, panW, size * 0.02, size * 0.01);
    pen.fill();
    pen.strokeStyle = ink;
    pen.stroke();

    if (label) {
      const cw = size * 0.24, ch = size * 0.11;
      const cx0 = px - cw / 2, cy0 = panY - ch - size * 0.01;
      pen.fillStyle = '#fffdf8';
      pen.strokeStyle = '#ffffff';
      pen.lineWidth = size * 0.01;
      pen.beginPath();
      pen.roundRect(cx0, cy0, cw, ch, size * 0.016);
      pen.stroke();
      pen.fill();
      pen.strokeStyle = highlightColor;
      pen.lineWidth = size * 0.004;
      pen.stroke();
      pen.fillStyle = ink;
      pen.font = '700 ' + size * 0.028 + 'px ' + theme.fontFamily;
      pen.textAlign = 'center';
      pen.textBaseline = 'middle';
      pen.fillText(label, px, cy0 + ch / 2, cw - size * 0.03);
    }
  };
  drawPan(lx, ly, String(props.leftLabel ?? '核心需求'), '#d9534f');
  drawPan(rx, ry, String(props.rightLabel ?? '锦上添花'), '#2b78b8');

  // 支点铆钉。
  pen.fillStyle = '#f5b82e';
  pen.beginPath();
  pen.arc(cx, pivotY, size * 0.018, 0, Math.PI * 2);
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.0035;
  pen.stroke();
  pen.restore();
}
`;

const wishPond = `export function renderFrame(ctx) {
  const { ctx2d: pen, width, height, progress, motion, theme, props } = ctx;
  const size = Math.min(width, height);
  const ink = '#3b2b1d';

  // 深紫星月夜空 + 地面平台。
  const sky = pen.createLinearGradient(0, 0, 0, height * 0.58);
  sky.addColorStop(0, '#171730');
  sky.addColorStop(1, '#312b4c');
  pen.fillStyle = sky;
  pen.fillRect(0, 0, width, height * 0.58);
  const ground = pen.createLinearGradient(0, height * 0.58, 0, height);
  ground.addColorStop(0, '#78685c');
  ground.addColorStop(1, '#584a40');
  pen.fillStyle = ground;
  pen.fillRect(0, height * 0.58, width, height * 0.42);

  // 确定性闪烁星辰与弯月。
  const rng = motion.createRng('wish-pond-stars');
  for (let i = 0; i < 36; i++) {
    const sx = rng.range(width * 0.04, width * 0.96);
    const sy = rng.range(height * 0.05, height * 0.48);
    const sr = rng.range(size * 0.002, size * 0.005);
    const twinkle = 0.45 + 0.55 * Math.sin(progress * Math.PI * 6 + i * 1.3);
    pen.fillStyle = motion.withAlpha('#fff4cc', twinkle);
    pen.beginPath();
    pen.arc(sx, sy, sr, 0, Math.PI * 2);
    pen.fill();
  }
  pen.save();
  pen.fillStyle = '#fde68a';
  pen.beginPath();
  pen.arc(width * 0.1, height * 0.14, size * 0.042, 0, Math.PI * 2);
  pen.fill();
  pen.fillStyle = '#1e1d39';
  pen.beginPath();
  pen.arc(width * 0.1 + size * 0.016, height * 0.14 - size * 0.008, size * 0.038, 0, Math.PI * 2);
  pen.fill();

  // 暖光路灯（避开左侧标题文字区）。
  for (const fx of [0.54, 0.95]) {
    const lx = width * fx, ly = height * 0.37;
    const glow = pen.createRadialGradient(lx, ly, size * 0.005, lx, ly, size * 0.11);
    glow.addColorStop(0, 'rgba(254,240,138,0.52)');
    glow.addColorStop(1, 'rgba(254,240,138,0)');
    pen.fillStyle = glow;
    pen.beginPath();
    pen.arc(lx, ly, size * 0.11, 0, Math.PI * 2);
    pen.fill();
    pen.fillStyle = '#332924';
    pen.fillRect(lx - size * 0.004, ly, size * 0.008, height * 0.21);
    pen.fillStyle = '#fef08a';
    pen.beginPath();
    pen.roundRect(lx - size * 0.016, ly - size * 0.022, size * 0.032, size * 0.028, size * 0.006);
    pen.fill();
  }

  // 2.5D 白边贴纸喷泉许愿池（含涟漪波纹与飘升光点）。
  const px = width * 0.36, py = height * 0.67, prx = size * 0.2, pry = size * 0.068;
  pen.fillStyle = 'rgba(0,0,0,0.22)';
  pen.beginPath();
  pen.ellipse(px, py + pry * 0.45, prx * 1.05, pry * 0.9, 0, 0, Math.PI * 2);
  pen.fill();
  pen.strokeStyle = '#ffffff';
  pen.lineWidth = size * 0.014;
  pen.fillStyle = '#d7cfc4';
  pen.beginPath();
  pen.ellipse(px, py, prx, pry, 0, 0, Math.PI * 2);
  pen.stroke();
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.0035;
  pen.stroke();
  pen.fillStyle = '#6ec6f5';
  pen.beginPath();
  pen.ellipse(px, py - pry * 0.06, prx * 0.84, pry * 0.72, 0, 0, Math.PI * 2);
  pen.fill();
  for (let k = 0; k < 3; k++) {
    const rp = (progress * 2.2 + k / 3) % 1;
    pen.strokeStyle = motion.withAlpha('#ffffff', (1 - rp) * 0.65);
    pen.lineWidth = size * 0.003;
    pen.beginPath();
    pen.ellipse(px, py - pry * 0.06, prx * (0.18 + 0.6 * rp), pry * (0.14 + 0.48 * rp), 0, 0, Math.PI * 2);
    pen.stroke();
  }

  // 右侧木质图标陈列架（3×4 卡片按进度弹入）。
  const sx = width * 0.63, sy = height * 0.28, sw = width * 0.3, sh = height * 0.44;
  pen.fillStyle = '#a97445';
  pen.strokeStyle = '#ffffff';
  pen.lineWidth = size * 0.012;
  pen.beginPath();
  pen.roundRect(sx, sy, sw, sh, size * 0.018);
  pen.stroke();
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.0035;
  pen.stroke();
  const cols = 4, rows = 3;
  const cw = (sw - size * 0.045) / cols, ch = (sh - size * 0.05) / rows;
  const palette = ['#38bdf8', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#fb7185'];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const pop = motion.spring(Math.max(0, progress * 1500 - idx * 60), { stiffness: 260, damping: 16 });
      const active = idx < 4;
      const x0 = sx + size * 0.022 + c * cw + cw * 0.1;
      const y0 = sy + size * 0.025 + r * ch + ch * 0.14;
      const w0 = cw * 0.8 * pop, h0 = ch * 0.72 * pop;
      if (w0 <= 1) continue;
      pen.fillStyle = active ? '#fffdf8' : 'rgba(255,253,248,0.28)';
      pen.beginPath();
      pen.roundRect(x0 + (cw * 0.8 - w0) / 2, y0 + (ch * 0.72 - h0) / 2, w0, h0, size * 0.012);
      pen.fill();
      if (active) {
        pen.fillStyle = palette[idx % palette.length];
        pen.beginPath();
        pen.arc(x0 + cw * 0.4, y0 + ch * 0.36, Math.min(w0, h0) * 0.24, 0, Math.PI * 2);
        pen.fill();
      }
    }
  }

  // 左上角叙事标题与徽章（避开底部字幕净空）。
  const badge = String(props.badge ?? '');
  if (badge) {
    pen.fillStyle = motion.withAlpha(theme.accent, 0.22);
    pen.strokeStyle = theme.accent;
    pen.lineWidth = size * 0.003;
    pen.beginPath();
    pen.roundRect(width * 0.07, height * 0.22, size * 0.16, size * 0.048, size * 0.024);
    pen.fill();
    pen.stroke();
    pen.fillStyle = '#f8fafc';
    pen.font = '700 ' + size * 0.022 + 'px ' + theme.fontFamily;
    pen.textAlign = 'center';
    pen.textBaseline = 'middle';
    pen.fillText(badge, width * 0.07 + size * 0.08, height * 0.22 + size * 0.024);
  }
  pen.textAlign = 'left';
  pen.textBaseline = 'alphabetic';
  pen.fillStyle = '#fffdf8';
  pen.font = '700 ' + size * 0.052 + 'px ' + theme.fontFamily;
  pen.fillText(String(props.title ?? ''), width * 0.07, height * 0.36, width * 0.5);
  pen.fillStyle = 'rgba(248,250,252,0.82)';
  pen.font = size * 0.028 + 'px ' + theme.fontFamily;
  pen.fillText(String(props.subtitle ?? ''), width * 0.07, height * 0.425, width * 0.5);
  pen.restore();
}
`;

/** 从公共目录取运行时和时长，每次插入独立源码与可持久化的默认参数。 */
export function buildSceneTemplate(templateId: SceneTemplateId) {
  const meta = SCENE_TEMPLATE_CATALOG.find((entry) => entry.id === templateId);
  if (!meta) throw new Error('未知舞台模板：' + templateId);
  switch (templateId) {
    case 'three_hero_stage':
      return { meta, code: hero, defaultProps: {} };
    case 'canvas_blueprint_orbit':
      return {
        meta,
        code: blueprint,
        defaultProps: { title: '轨道结构', subtitle: '八面体投影研究' },
      };
    case 'canvas_corkboard_stage':
      return {
        meta,
        code: corkboard,
        defaultProps: {
          title: '需求优先级权衡',
          leftLabel: 'P0 核心痛点',
          rightLabel: 'P2 锦上添花',
          tilt: '-0.18',
        },
      };
    case 'canvas_wish_pond_stage':
      return {
        meta,
        code: wishPond,
        defaultProps: {
          badge: 'STORY',
          title: '从模糊愿望到清晰架构',
          subtitle: '2.5D 贴纸风叙事舞台 · 逐帧确定性渲染',
        },
      };
  }
}
