# 编写与定制导演技能（Director Skills）

Linetest 的 AI 导演剪辑知识完全以纯 Markdown 技能包组织，**无需修改任何 TypeScript 代码**即可定制选镜规则、节奏模板、配色规范或特定行业题材配方。

---

## 1. 技能目录结构与加载优先级

随包内置技能位于仓库根目录 `skills/linetest-director/`：

```text
skills/linetest-director/
├── prompts/                   # 宿主注入的 3 类短提示词（system / first-turn / permission-*）
├── talking-head/              # 题材技能：口播
├── vlog/                      # 题材技能：旅行与实拍 Vlog
├── news/                      # 题材技能：新闻解读
├── product/                   # 题材技能：产品介绍
├── explainer/                 # 题材技能：科普与技术讲解
├── course/                    # 题材技能：多集课程
├── timeline-basics/           # 能力技能：时间轴基础 + references/
├── packaging/                 # 能力技能：实拍包装与容器 + references/
├── custom-scene/              # 能力技能：创意舞台 + references/styles.md
├── ui-replica/                # 能力技能：界面复刻 + references/
├── voice-audio/               # 能力技能：配音、底乐与微音效 + references/
├── portrait/                  # 能力技能：9:16 竖屏重排
├── screen-capture/            # 能力技能：录屏演示
└── review/                    # 能力技能：出片检查
```

### 用户本地覆盖与新增（热加载）

无需重新编译应用，只需在本地配置目录放置技能即可自动生效：

```text
<configDir>/skills/linetest-director/<skill-name>/
├── SKILL.md
└── references/
    └── <topic>.md
```

- 默认 `<configDir>` 为 `~/.linetest`（调试时可通过 `LINETEST_CONFIG_DIR` 重定向至临时目录）。
- 同名 `<skill-name>` 会覆盖内置版本；新名称会作为新技能自动出现在导演的 `read_skill()` 技能目录中。
- 安全边界：宿主加载 `references/*.md` 时严格限制在当前技能目录内，拒绝目录穿越、软链接与硬链接。

---

## 2. `SKILL.md` 格式规范（Agent Skills）

每个技能的 `SKILL.md` 必须以 YAML frontmatter 开头，仅包含 `name` 与 `description`：

```markdown
---
name: finance-explainer
description: 财经与财报拆解短视频剪辑规范，含数据卡片节奏、图表对比和免责声明摆放。
---

# 财经拆解剪辑规范

## 选镜与开场节奏
- 前 3 秒给出核心结论数字与对比钩子，避免空镜或泛泛开场。
- 单张静态画面停留不超过 5 秒；每引入一个核心财务指标配合局部高亮或参数卡。

## 工具调用建议
- 图表对比优先选用 `principle_distribution_compare` 或 `principle_timeline_bars`。
- 如需查阅字段参数，请调用 `read_skill({ name: 'finance-explainer', file: 'metrics-cheatsheet.md' })`。
```

---

## 3. 编写高质量导演技能的 5 条经验

1. **保持 `description` 短小精准**：宿主只把所有技能的“名称：描述”目录注入首轮上下文，描述要让导演一眼判断“什么时候该读这份技能”。
2. **正文与查表分离**：把工作流原则与硬红线写在 `SKILL.md`（建议控制在 80–150 行内），把参数表、配色配方与示例 JSON 放到 `references/*.md`，让导演按需分页读取，避免污染对话上下文。
3. **坚持对话主导原则**：技能文案不得指示导演绕过修改卡、不得向普通用户暴露内部工具名或技能文件名。
4. **明确可验证的成片标准**：尽量写可量化的约束（如“开场 3 秒内出现主体”“字幕不超过 2 行”“单镜头最长静止 ≤ 6 秒”“导出前用 `preview` 抽检首中尾帧”）。
5. **用真实导演实测**：改动或新增技能后，请按 [测试规范](../standards/TESTING-STANDARDS.md#4-真实-ai-导演端到端验收口径) 启动隔离配置的真实桌面端，用自然语言驱动真实模型完成整条成片导出并视听核验。
