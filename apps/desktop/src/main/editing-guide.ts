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
  '3. 一切改动走修改卡：绝不直接改写 linetest.json 或解锁定稿片段；剪辑用 propose_timeline_edit，原语画面用 propose_primitive_scene，确定性 SVG 自定义动画用 propose_custom_scene，配音合成用 synthesize_narration（合成后生成可试听修改卡）。相关联的联动操作打包在同一张修改卡中。',
  '4. 质量与交付：大改画面后调用 inspect_frames 检查排版溢出/遮挡；导出前调用 preflight_export，再按需调用 export_subtitles / export_video。',
  '5. 如需准确的原语参数模板、自定义画面 evalFrame 写法、配音节奏或质检配方，请调用 get_editing_guide(topic) 按需查阅（workflow / primitives / custom_scene / timing_audio / layout_qa）。',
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
3. **高光动效（按需）**：片头或定制流程动画用 \`propose_custom_scene\` 提交确定性 \`evalFrame(ctx)\` / \`renderFrame(ctx)\` SVG 组件，宿主先做沙箱编译校验再出修改卡。
4. **真实配音与节奏对齐**：用户接受骨架后，对人声轨片段调 \`synthesize_narration\` 合成真实 WAV 与词级时间；若音频长于对应主画，再用 \`propose_timeline_edit\` 延长主画并整体顺延后续片段，绝不截断旁白。
5. **视觉自检**：调 \`inspect_frames\` 抽检每幕代表帧（横屏 16:9 / 竖屏 9:16），修复 \`text_truncated\` / \`overlap\` / \`outside_safe_area\` / \`font_too_small\`。
6. **预检与导出**：调 \`preflight_export\` 确认 \`ok: true\`，再按需调 \`export_subtitles\`（SRT/VTT）与 \`export_video\`（MP4）。

## 修改卡与锁铁律
- 联动改动（如缩片头 + 后续整体前移 + 加转场）必须合并到**同一张修改卡**。
- \`locked: true\` 的定稿片段不可修改；如涉及请提醒创作者手动解锁。`,
  },
  primitives: {
    title: '7 类内置视觉原语与 8 类语义动作模板',
    markdown: `# 内置视觉原语与语义动作速查

所有原语含公共字段：\`id\`（场景内唯一）、\`label?\`、\`morphId?\`。

## 7 类原语（\`PrimitiveObject\`）
1. \`code_stepper\`：\`{ id, kind: "code_stepper", label?, language: "ts", steps: ["step1", "step2"] }\`（每步 <=10 行，单行 <=58 字符）
2. \`terminal_box\`：\`{ id, kind: "terminal_box", label?, lines: ["$ cmd", "output"] }\`（3-7 行最佳）
3. \`diagram_graph\`：\`{ id, kind: "diagram_graph", label?, nodes: [{ id, label }], edges: [{ id, from, to, label? }] }\`（edges 端点必须在 nodes 中，3-6 节点最佳）
4. \`queue_track\`：\`{ id, kind: "queue_track", label?, items: [{ id, label }] }\`
5. \`matrix_grid\`：\`{ id, kind: "matrix_grid", label?, cells: [["列1","列2"], ["值1","值2"]] }\`（<=4 列 × 5 行）
6. \`callout_card\`：\`{ id, kind: "callout_card", title, body }\`（适合叠加轨重点提示）
7. \`math_formula\`：\`{ id, kind: "math_formula", label?, latex: "E(T) = 3.75\\\\text{ ms}" }\`

## 8 类语义动作（\`SemanticAction\`）
格式：\`{ id, targetId, kind, timing: { atTick } | { anchor: { targetClipId, cueId, offsetTicks } }, durationTicks, params }\`
- \`kind\` 可选：\`step\`（推进代码/终端）、\`highlight\`（高亮节点/对象）、\`connect\`（点亮连线）、\`enqueue\`（入队）、\`fill\`、\`compare\`、\`count\`、\`decompose\`。
- \`targetId\` 必须匹配同场景中的某个对象 \`id\`。`,
  },
  custom_scene: {
    title: '自定义确定性画面（propose_custom_scene）编写规范',
    markdown: `# 自定义确定性画面规范（propose_custom_scene）

## 沙箱契约
- 导出函数：\`export function evalFrame(ctx: CustomSceneContext): string | { svg: string; elements?: { id: string; box: { x: number; y: number; width: number; height: number } }[] }\`（也兼容 \`renderFrame(ctx)\` 或默认导出单参数纯函数）
- 直接返回纯 SVG 内部片段字符串（禁止 JSX、禁止 \`<script>\` / \`foreignObject\` / \`on*=\`）。
- 严格禁止：\`import\`、\`require\`、\`Math.random\`、\`Date\`、\`performance\`、\`setTimeout\`、\`fetch\`、\`window\`、\`document\`、\`process\`、\`eval\`。
- \`ctx\` 字段：\`frameIndex\`、\`localFrame\`、\`totalFrames\`、\`progress\`（0..1）、\`width\`、\`height\`（16:9 为 1920×1080，9:16 为 1080×1920）、\`fps\`、\`theme\`（\`background\`/\`surface\`/\`text\`/\`muted\`/\`accent\`）、\`props\`。

## 最小示例
\`\`\`ts
export function evalFrame(ctx: {
  progress: number; width: number; height: number;
  theme: { background: string; text: string; muted: string; accent: string };
  props: { title?: string; subtitle?: string };
}) {
  const { width, height, progress, theme, props } = ctx;
  const ease = 1 - Math.pow(1 - Math.min(1, Math.max(0, progress)), 3);
  const cx = width / 2, cy = height / 2;
  const barW = Math.round(width * 0.42 * ease);
  return \`
    <rect x="0" y="0" width="\${width}" height="\${height}" fill="\${theme.background}" />
    <text x="\${cx}" y="\${cy - 20}" text-anchor="middle" fill="\${theme.text}" font-size="60" font-weight="700">\${props.title ?? '技术演示'}</text>
    <text x="\${cx}" y="\${cy + 34}" text-anchor="middle" fill="\${theme.muted}" font-size="28">\${props.subtitle ?? ''}</text>
    <rect x="\${cx - width * 0.21}" y="\${cy + 68}" width="\${barW}" height="6" rx="3" fill="\${theme.accent}" />
  \`;
}
\`\`\`
- 必须按 \`ctx.width\` / \`ctx.height\` 自适应布局，四周留出 >=8% 安全边距。`,
  },
  timing_audio: {
    title: '60,000 ticks/s 节奏换算与 TTS 配音对齐规范',
    markdown: `# 节奏换算与配音对齐

## 时间换算（1 秒 = 60,000 ticks）
- \`0.25s = 15000\`（轻快停顿） | \`0.4s = 24000\`（交叉叠化转场） | \`3s = 180000\`（片头） | \`5s = 300000\`（标准单幕） | \`6s = 360000\`（中长镜头）

## 旁白与配音规范
1. 人声轨每条片段放 1-2 句短句（12-28 字），中文语速按约 3.8-4.2 字/秒预估。
2. 调 \`synthesize_narration({ clipId, text?, voice? })\` 调用已配置的 TTS（如本地 MCP TTS / OpenAI / 系统配音）合成真实 WAV 并产出可试听修改卡。
3. **不截断人声**：若缩短画面导致旁白溢出，必须改写精简旁白后重配，或延长主画并顺延后续片段，绝不硬裁半句话。
4. 幕内两句间留 0.25s-0.4s 气口；跨幕旁白在转场开始后约 0.2s 进入最自然。`,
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
