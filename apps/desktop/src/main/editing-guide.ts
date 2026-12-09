import type { EditingGuideTopic } from '@linetest/contracts';

/**
 * 新 ACP 会话首轮自动附带的精简导演引导（约 260 字，跨通道通用）：
 * 告诉智能体 Linetest 的核心边界、工具路由与渐进式 `get_editing_guide` 入口，避免每次猜参数。
 */
export const ACP_DIRECTOR_BOOTSTRAP = [
  '[Linetest 工作台导演上下文]',
  '你正在 Linetest 桌面视频剪辑台内协助创作者编辑当前作品，请严格遵守：',
  '1. 先读再改：开工前先调用 get_work_outline（按需调用 list_assets / inspect_clip / inspect_frames）获取真实轨道 ID、片段 ID、时间范围与定稿锁状态。',
  '2. 统一时间单位：时间轴使用整数 60,000 ticks/s（3 秒 = 180000 ticks，0.4 秒 = 24000 ticks）；inspect_frames 使用从 0 开始的整数帧号。',
  '3. 一切改动走修改卡：绝不直接改写 linetest.json 或解锁定稿片段；剪辑用 propose_timeline_edit，原语画面用 propose_primitive_scene，自定义动效/Canvas 2D/Three.js 3D 画面用 propose_custom_scene（支持 runtime: "svg" | "canvas2d" | "three"），配音合成用 synthesize_narration（合成后生成可试听修改卡）。相关联的联动操作打包在同一张修改卡中。',
  '4. 质量与交付：大改画面后调用 inspect_frames 检查排版溢出/遮挡；导出前调用 preflight_export，再按需调用 export_subtitles / export_video。',
  '5. 用 get_editing_guide 按主题查规范：workflow 查成片预设与 set_visual_theme，primitives 查三段式镜头、标注和转场，timing_audio 查配音与 J/L-cut，custom_scene 查自定义画面，layout_qa 查质检。',
].join('\n');

interface GuideSection {
  readonly title: string;
  readonly markdown: string;
}

const GUIDE_SECTIONS: Record<EditingGuideTopic, GuideSection> = {
  workflow: {
    title: 'Linetest 全流程视频导演工作流',
    markdown: `# Linetest 全流程视频导演工作流

## 标准 6 步闭环（从空白作品到导出 MP4）
1. **摸底与规划**：先调 \`get_work_outline\` + \`list_assets\`，确认现有轨道、片段、画幅与可用配音引擎。
2. **搭建骨架（修改卡）**：用 \`propose_timeline_edit\` 一次性建立所需轨道（\`add_track\`）、主画片段（\`add_clip\`）、旁白片段（\`voice\` 轨 \`narration\`）与克制的转场（如 \`fade\` 24000 ticks = 0.4s）。提示用户先点「试看」再点「接受」。
3. **高光动效与 3D 镜头（按需）**：片头、MG 动效、粒子流光、数据可视化或 3D 空间场景用 \`propose_custom_scene\` 提交确定性代码（\`runtime: "svg" | "canvas2d" | "three"\`），宿主先做沙箱编译与冒烟校验再出修改卡。
4. **真实配音与节奏对齐**：用户接受骨架后，对人声轨片段调 \`synthesize_narration\` 合成真实 WAV 与词级时间；若音频长于对应主画，再用 \`propose_timeline_edit\` 延长主画并整体顺延后续片段，绝不截断旁白。
5. **视觉自检**：调 \`inspect_frames\` 抽检每幕代表帧（横屏 16:9 / 竖屏 9:16），修复 \`text_truncated\` / \`overlap\` / \`outside_safe_area\` / \`font_too_small\`。
6. **预检与导出**：调 \`preflight_export\` 确认 \`ok: true\`，再按需调 \`export_subtitles\`（SRT/VTT）与 \`export_video\`（MP4）。

## 选择成片主题

用 \`propose_timeline_edit\` 提议 \`set_visual_theme\`。命令的 \`visualTheme\` 要传所选预设的完整色板、字体、\`presetId\` 与 \`surfacePattern\`，并可选 \`subtitleStyle\`（\`"bar"\` 经典底条或 \`"pill"\` 紧凑圆角深灰胶囊）。例如工程蓝图命令为 \`{"type":"set_visual_theme","visualTheme":{"presetId":"blueprint","surfacePattern":"blueprint","subtitleStyle":"pill","background":"#0d2542","foreground":"#e0f2fe","accent":"#38bdf8","fontFamily":"sans-serif"}}\`。

| presetId | 用途 | surfacePattern | background / foreground / accent | fontFamily |
| --- | --- | --- | --- | --- |
| cyber_dark | 暗底代码演示 | dots | #0b101b / #f8fafc / #38bdf8 | sans-serif |
| draft_paper | 纸稿科普 | paper | #f7f3ea / #1c1917 / #d97706 | serif |
| blueprint | 工程拆解 | blueprint | #0d2542 / #e0f2fe / #38bdf8 | sans-serif |
| review_light | 评测对比 | grid | #f4f6f9 / #0f172a / #10b981 | sans-serif |
| editorial_warm | 论文精读 | clean | #fafaf7 / #18181b / #6366f1 | sans-serif |

## 修改卡与锁铁律
- 联动改动（如缩片头 + 后续整体前移 + 加转场）必须合并到**同一张修改卡**。
- \`locked: true\` 的定稿片段不可修改；如涉及请提醒创作者手动解锁。`,
  },
  primitives: {
    title: '12 类内置视觉原语与 8 类语义动作模板',
    markdown: `# 内置视觉原语与语义动作速查

所有原语含公共字段：\`id\`（场景内唯一）、\`label?\`、\`morphId?\`。

## 镜头特效与转场

通过 \`propose_effect\` 添加特效或转场。对 \`zoom\` 和 \`focus\`，用 \`enterFraction\` 与 \`exitFraction\` 指定入场与退场各占特效时段的比例（各 0–0.5），中间保持。仅 \`zoom\` 可指定 \`easing\` 为 \`smooth\`、\`snappy\` 或 \`linear\`。
\`annotation\` 的 \`shape\` 可选圈注 \`circle\`、下划线 \`underline\`、引线 \`leader\`、荧光笔 \`highlighter\`、花括号 \`brace\`、印章 \`stamp\`。可用 \`label\` 写 1–32 字短注，用 \`color\` 设置 #RRGGBB 或 #RRGGBBAA 颜色。

转场可选硬切 \`cut\`、叠化 \`fade\`、推进 \`push\`、滑入 \`slide\`、擦除 \`wipe\`、语义变形 \`semantic_morph\`、缩放叠化 \`zoom_dissolve\`、过黑 \`dip_black\`、过白 \`dip_white\`。对推进、滑入、擦除可用 \`direction\` 指定 \`left\`、\`right\`、\`up\` 或 \`down\`。

## 14 类原语（\`PrimitiveObject\`）
1. \`code_stepper\`：\`{ id, kind: "code_stepper", label?, language: "ts", steps: ["step1", "step2"] }\`（每步 <=10 行，单行 <=58 字符）
2. \`terminal_box\`：\`{ id, kind: "terminal_box", label?, lines: ["$ cmd", "output"] }\`（3-7 行最佳）
3. \`diagram_graph\`：\`{ id, kind: "diagram_graph", label?, nodes: [{ id, label }], edges: [{ id, from, to, label? }] }\`（edges 端点必须在 nodes 中，3-6 节点最佳）
4. \`queue_track\`：\`{ id, kind: "queue_track", label?, items: [{ id, label }] }\`
5. \`matrix_grid\`：\`{ id, kind: "matrix_grid", label?, cells: [["列1","列2"], ["值1","值2"]] }\`（<=4 列 × 5 行）
6. \`callout_card\`：\`{ id, kind: "callout_card", title, body }\`（适合叠加轨重点提示）
7. \`math_formula\`：\`{ id, kind: "math_formula", label?, latex: "E(T) = 3.75\\\\text{ ms}" }\`

8. \`data_chart\` 以 \`chartType\` 选择横向柱图 \`bar\`、折线 \`line\`、散点 \`scatter\` 或点阵 \`waffle\`。必填 \`title\` 和非空 \`items\`，可填 \`unit\`。每项含唯一 \`id\`、\`label\`、数值 \`value\`，可填数值 \`secondaryValue\`、文字 \`badge\`、布尔 \`highlight\`。用 \`compare\` 对齐两组数值的讲解节拍。
9. \`quote_card\` 填写 \`source\` 和引文 \`quote\`，可填 \`author\`、\`badge\`。关键词数组 \`highlights\` 默认为空，宜选引文原词，在旁白读到时安排 \`highlight\`。
10. \`compare_table\` 的 \`columns\` 至少含两个列名，\`rows\` 至少一行。每行含唯一 \`id\` 和至少两个字符串或数值组成的 \`cells\`，可填布尔 \`highlight\`。可填 \`title\` 和从零开始的非负整数 \`highlightColumn\`。按列对齐单元格，在讲到差异时安排 \`compare\`。
11. \`metric_hud\` 填写 \`title\` 和非空 \`metrics\`。\`layout\` 可选大数字 \`counter\`（默认）、指标并列 \`kpi_row\`、里程碑 \`timeline\`。每项含唯一 \`id\`、\`label\`、数字或字符串 \`value\`，可填数字 \`fromValue\`、文字 \`unit\`、布尔 \`accent\`。数字变化配 \`count\`，逐项讲解配 \`step\`。
12. \`pip_frame\` 的 \`style\` 可选圆框 \`circle\`、圆角框 \`rounded\`（默认）、浏览器框 \`browser_window\`、设备卡 \`device_card\`。可填 \`title\`、\`subtitle\`、\`speaker\`、\`badge\`。画中画素材另放媒体片段，在讲者接话或演示开始时安排 \`highlight\`。
13. \`mascot_badge\` 贴纸风讲解角色：\`mood\` 可选 \`happy\` / \`thinking\` / \`confused\` / \`sweat\` / \`idea\` / \`pray\` / \`confident\` / \`surprised\`，\`style\` 可选 \`monocle\`（默认）/ \`classic\` / \`minimal\`，可填 \`name\`、\`speech\`、\`accentColor\`；配合 \`step\`（\`params: { mood }\`）切换表情或 \`highlight\` 触发弹跳。
14. \`kanban_board\` 通用纸艺故事卡与多栏看板：\`layout\` 可选 \`story_card\`（彩色标签行故事卡）或 \`columns\`（多栏贴纸看板，如 P0/P1/P2），必填 \`title\` 与非空 \`columns\`（每栏含 \`id\`、\`title\`、可选 \`tag\`、\`tone\`: \`accent|warm|cool|muted\` 及非空 \`cards\`），可配合 \`fill\` / \`step\` / \`highlight\` 逐条推进或聚焦。

内置舞台模板（\`insert_scene_template\`）支持 4 套：\`three_hero_stage\`、\`canvas_blueprint_orbit\`、\`canvas_corkboard_stage\`（软木板+物理天平）、\`canvas_wish_pond_stage\`（星夜许愿池+展示架）；内置微音效（\`insert_sfx\`）支持 8 种：\`pop\` / \`whoosh\` / \`ding\` / \`check\` / \`type\` / \`swoosh\` / \`stamp\` / \`chime\`。

上述动作的 \`targetId\` 均填写原语对象本身的 \`id\`。

## 8 类语义动作（\`SemanticAction\`）
格式：\`{ id, targetId, kind, timing: { atTick } | { anchor: { targetClipId, cueId, offsetTicks } }, durationTicks, params }\`
- \`kind\` 可选：\`step\`（推进代码/终端）、\`highlight\`（高亮节点/对象）、\`connect\`（点亮连线）、\`enqueue\`（入队）、\`fill\`、\`compare\`、\`count\`、\`decompose\`。
- \`targetId\` 必须匹配同场景中的某个对象 \`id\`。`,
  },
  custom_scene: {
    title: '自定义确定性画面（SVG / Canvas 2D / Three.js）编写规范',
    markdown: `# 自定义确定性画面规范（propose_custom_scene）

## 三种运行时选择（\`runtime\`）
- \`svg\`（默认）：矢量排版、图标、信息图、标注 HUD；导出 \`evalFrame(ctx)\` 或 \`renderFrame(ctx)\` 返回纯 SVG 片段。
- \`canvas2d\`：高精度 MG 动效、粒子/波纹、数据曲线、手绘质感、3D 线框投影（可参考 \`ctx.motion.project3D\`）；导出可选 \`setup(env)\` + \`renderFrame(ctx, state)\` + 可选 \`dispose(state)\`。
- \`three\`：真实 3D 空间镜头、PBR 光影、粒子星河、3D 地形网格、Bloom 泛光、产品 3D 样机与本地 \`.glb\` 模型加载；导出 \`setup(env)\` + \`renderFrame(ctx, state)\` + 可选 \`dispose(state)\`。

## 共同安全与确定性铁律
- 严格禁止：\`import\`、\`require\`、\`Math.random\`、\`Date\`、\`performance\`、\`setTimeout\`、\`requestAnimationFrame\`、\`fetch\`、\`window\`、\`document\`、\`process\`、\`eval\`。
- **纯帧求值**：每一帧状态必须直接由 \`ctx.localFrame\` / \`ctx.progress\`（0..1） / \`ctx.timeSec\` 计算，严禁 \`mesh.rotation.y += 0.01\` 累加，确保任意跳帧、倒放与导出像素一致。
- **内置确定性工具库（\`ctx.motion\` / \`env.motion\`）**：
  - \`clamp / lerp / smoothstep / remap / segment(p, a, b) / stagger(p, i, n, span) / envelope(p, inEnd, outStart)\`
  - \`ease(name, t)\`（\`easeOutCubic / easeInOutCubic / easeOutExpo / easeOutBack / easeOutQuart / easeOutElastic / snappy / smooth\`）
  - \`spring(elapsedMs, { stiffness, damping, mass })\`
  - \`createRng(seed)\`（替代 \`Math.random\`：\`next / range / int / pick / gaussian\`）、\`noise2D(x, y, seed)\`、\`fbm2D(x, y, octaves, seed)\`
  - \`hexToRgb / withAlpha / mixHex / project3D(x, y, z, opts)\`
- **本地素材读取（\`env.assets\` / \`ctx.assets\`，仅 canvas2d / three）**：\`await env.assets.loadImage(assetId)\`、\`await env.assets.loadTexture(assetId)\`、\`await env.assets.loadGltf(assetId)\`（只读作品 \`assets/\` 已登记素材）。
- \`theme\` 字段：\`background\`、\`foreground\`、\`accent\`、\`fontFamily\`（按 \`ctx.width\` / \`ctx.height\` 自适应布局，留出 >=8% 安全边距）。

## 模板 1：Canvas 2D（\`runtime: "canvas2d"\`）
\`\`\`ts
export function setup(env: any) {
  const rng = env.motion.createRng('particles');
  const dots = Array.from({ length: 64 }, () => ({
    x: rng.range(-1, 1),
    y: rng.range(-1, 1),
    z: rng.range(-1, 1),
  }));
  return { dots };
}

export function renderFrame(ctx: any, state: any) {
  const { ctx2d, clear, width, height, progress, theme, motion, props } = ctx;
  clear(theme.background);
  const rotY = progress * Math.PI * 2;
  const enter = motion.ease('easeOutExpo', motion.segment(progress, 0, 0.25));
  ctx2d.fillStyle = motion.withAlpha(theme.accent, 0.85 * enter);
  for (const p of state.dots) {
    const pt = motion.project3D(p.x, p.y, p.z, { fov: Math.min(width, height) * 0.5, distance: 3.2, cx: width / 2, cy: height / 2, rotY, rotX: 0.35 });
    ctx2d.beginPath();
    ctx2d.arc(pt.x, pt.y, Math.max(2, pt.scale * 0.02), 0, Math.PI * 2);
    ctx2d.fill();
  }
  ctx2d.fillStyle = theme.foreground;
  ctx2d.font = \`700 \${Math.round(Math.min(width, height) * 0.06)}px \${theme.fontFamily}\`;
  ctx2d.textAlign = 'center';
  ctx2d.fillText(String(props.title ?? 'Canvas 2D 动效'), width / 2, height * 0.84);
}
\`\`\`

## 模板 2：Three.js 3D 场景 + Bloom（\`runtime: "three"\`）
\`\`\`ts
export function setup(env: any) {
  const { THREE, addons, scene, camera, theme, createComposer } = env;
  scene.background = new THREE.Color(theme.background);
  camera.position.set(0, 1.4, 5.2);
  const light = new THREE.DirectionalLight(0xffffff, 2.2);
  light.position.set(4, 6, 5);
  scene.add(light, new THREE.AmbientLight(0xffffff, 0.5));
  const geo = new addons.RoundedBoxGeometry(1.8, 1.8, 1.8, 6, 0.22);
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(theme.accent),
    metalness: 0.35,
    roughness: 0.2,
    emissive: new THREE.Color(theme.accent),
    emissiveIntensity: 0.25,
  });
  const mesh = new THREE.Mesh(geo, mat);
  scene.add(mesh);
  const composer = createComposer(scene, camera, { bloom: { strength: 0.55, radius: 0.4, threshold: 0.25 } });
  return { mesh, composer };
}

export function renderFrame(ctx: any, state: any) {
  const { camera, progress, motion } = ctx;
  const enter = motion.ease('easeOutExpo', motion.segment(progress, 0, 0.25));
  state.mesh.scale.setScalar(0.2 + 0.8 * enter);
  state.mesh.rotation.set(0.45, progress * Math.PI * 2, 0.15);
  camera.lookAt(0, 0, 0);
  state.composer.render();
}
\`\`\`
- \`env.addons\` 提供：\`GLTFLoader\`、\`RoundedBoxGeometry\`、\`EffectComposer\`、\`RenderPass\`、\`UnrealBloomPass\`、\`OutputPass\`；如未用 \`composer\`，可直接调 \`ctx.render()\`（不调用也会自动渲染默认 \`scene/camera\`）。`,
  },
  timing_audio: {
    title: '60,000 ticks/s 节奏换算与 TTS 配音对齐规范',
    markdown: `# 节奏换算与配音对齐

## 时间换算（1 秒 = 60,000 ticks）
- \`0.25s = 15000\`（轻快停顿） | \`0.4s = 24000\`（交叉叠化转场） | \`3s = 180000\`（片头） | \`5s = 300000\`（标准单幕） | \`6s = 360000\`（中长镜头）

## 独立声音切点

导出时，把转场的 \`fromClipId\`、\`toClipId\` 指向同一条 \`audio\` 或 \`voice\` 轨上首尾相接、均采用音频素材的两段。用 \`audioOffsetTicks\` 独立于画面转场时长控制声音。负值为 J-cut，例如 -12000 让后镜声音提前 0.2 秒进入，源入点和时间轴起点需有余量。正值为 L-cut，例如 18000 让前镜声音延后 0.3 秒退出，最多延至素材或成片末尾。素材时长未知时，只使用已知取段内的余量。零或省略沿用原切点。画面轨的视频内嵌声流不参与此混音。

## 旁白与配音规范
1. 人声轨每条片段放 1-2 句短句（12-28 字），中文语速按约 3.8-4.2 字/秒预估。
2. 调 \`synthesize_narration({ clipId, text?, voice? })\` 调用已配置的 TTS（如本地 MCP TTS / OpenAI / 系统配音）合成真实 WAV 并产出可试听修改卡。
3. **不截断人声**：若缩短画面导致旁白溢出，必须改写精简旁白后重配，或延长主画并顺延后续片段，绝不硬裁半句话。
4. 幕内两句间留 0.25s-0.4s 气口；跨幕旁白在转场开始后约 0.2s 进入最自然。`,
  },
  // 新主题先发布契约，完整内容在后续阶段接入。
  visual_direction: {
    title: '视觉导演',
    markdown:
      '本主题的完整指南尚未接通。现阶段可查阅 `workflow` 了解成片风格与视觉主题，查阅 `primitives` 了解镜头组织，并按 `layout_qa` 对已经采用的画面抽帧检查。',
  },
  capture_packaging: {
    title: '录屏与包装',
    markdown:
      '本主题的完整指南尚未接通。需要核对已有录屏时，可以用 `inspect_clip` 查看当前采用候选与点击事件，再用 `timing_audio` 查声画衔接方法，用 `layout_qa` 查导出前的检查项。',
  },
  portrait_short: {
    title: '竖屏短片',
    markdown:
      '本主题的完整指南尚未接通。现阶段可按 `layout_qa` 抽检竖版代表帧，逐一核对文字截断、元素遮挡和安全区；确定需要调整的片段后，通过 `propose_timeline_edit` 提交修改卡。',
  },
  layout_qa: {
    title: '双画幅视觉自检（inspect_frames）与导出预检清单',
    markdown: `# 双画幅排版自检与导出预检

## 抽帧质检（inspect_frames）
- 每幕抽取中段代表帧（30fps 下秒数 × 30 即为整数帧号），至少覆盖当前画幅；双画幅作品同时检查 \`16:9\` 与 \`9:16\`。
- 问题修复：
  - \`text_truncated\`：精简文案、缩短单行代码或拆分多步；
  - \`overlap\`：一幕聚焦 1 个主原语 + 最多 1 个说明卡；
  - \`outside_safe_area\`：使用相对 \`ctx.width/height\` 坐标并保留 >=8% 四周边距；
  - \`font_too_small\`：减少表格行列或用 \`set_transform\` 给 \`9:16\` 单独调整构图。

## 导出前核对
1. 调 \`preflight_export\` 确保无 \`severity: "error"\`；
2. 字幕导出调 \`export_subtitles({ format: "srt" | "vtt" })\`；
3. 成片导出调 \`export_video({ preset? })\`，汇报最终文件路径与任何授权警告。`,
  },
};

/** 按主题返回精简权威的制作规范文本，供内置 MCP 工具 `get_editing_guide` 渐进式披露。 */
export function getEditingGuide(topic: EditingGuideTopic) {
  const section = GUIDE_SECTIONS[topic];
  return {
    topic,
    title: section.title,
    markdown: section.markdown,
  };
}
