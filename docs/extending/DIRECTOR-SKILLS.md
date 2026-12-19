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

### 只给指定作品使用的创作模板

在「模板中心」可以预览随应用提供的短片。选择「使用模板」直接开始，也可以点「以此为底做模板」，改写指导和名称后保存。副本默认保留原版封面，添加自己的样片时可以自动生成新封面。内置模板位于 `apps/desktop/resources/guides/<id>/`，只在读取时与个人模板合并。目录同名时优先显示个人模板。

在「模板中心」或「新建作品 → 创作模板」中选择「新建模板」。也可以在工作台左上角点「模板」打开模板库。已有模板时，点模板短名，再点「更换模板」进入模板库。从空白开始只需一句话。选已有底稿时，先写这次想改的内容，需要时再展开原指导。带排版的底稿可以改默认画幅，或关闭「沿用排版和动效」只参考文字。原版样片展示原作效果，不会随输入实时更新。

编辑器将改动与原指导合写到正文，改动优先。再次编辑时按「我的改动」和「原模板指导」两个完整的 Markdown 标题拆分，手动改掉标题后仍会保留整篇正文。也可以手写 `<configDir>/templates/guides/travel/SKILL.md`，模板选择器会自动重读本机目录。

```markdown
---
name: travel
description: 旅行短片，保留现场声音。
---

# 周末旅行

开场保留几秒现场声，镜头缓慢向前推进。旁白只讲画面看不到的事。
```

`name` 与目录同名，使用 2–64 位小写字母、数字、连字符或下划线，以字母或数字开头。一级标题为显示名，省略时使用目录名。显示名最多 60 字，简介最多 240 字，正文最多 4000 字。可以在同目录放置 `cover.jpg` 和 `preview.mp4`。编辑器会把封面缩小为 JPEG，保留横竖方向。预览支持 32 MB 以内、桌面端可播放的 MP4，未提供封面时自动截取静帧。封面和预览只供选用时查看，不会发送给导演、复制进作品或限制成片画幅。

模板独立于全局导演技能。同名模板不会覆盖内置技能，也不会自动出现在其他作品的导演提示中。选用时，主进程将名称、简介、标识、正文与可选设计引用作为快照写入 `linetest.json` 的 `templateContext.guide`，随作品移动。不要将密钥或隐私内容写入模板。删除模板库条目不会移除作品里的副本。作品副本与本机库不一致时，导演的修改需要手动确认。

内置 16 套模板中有 13 套可以沿用排版和动效。例如选「海岬灯火」后说“做个厦门夜游片头，叫等一班晚渡，天上挂一弯月牙”，导演可以保留灯塔的扫光，把圆月换成弯月。另有 3 套只参考文字，适合自由发挥。新增主题的画件、风格和选项见[导演画件目录](../../skills/linetest-director/packaging/references/templates.md)。

海岬、汽水、像素城市、扣篮、山水、玫瑰、书衣、话筒和彩玻璃使用[原创底片](../../apps/desktop/src/main/domains/templates/html-builtin/sources/studio/photos/SOURCES.md)。画件保存时把各自的图片嵌入源码。画幅、标题和装饰可以随作品变化，换口味会切换汽水色调，选网球或雏菊会切换到矢量画面。若需要展示特定商品包装、真实地点或人物，请使用自己的素材。

想让模板复用同一套排版和动效，可以在模板中心选择「撞色网点 · 音乐海报 → 以此为底做模板」，再用自己的话改写指导。手写模板也可以在开头的两个 `---` 之间加上这三行。

```yaml
componentId: html_halftone_poster
styleKitId: style_riso
aspectRatio: '9:16'
```

三项一起填写，或全部省略。画件须为当前可用的内置 HTML 画件，风格包须为内置风格，画幅可选 `9:16` 或 `16:9`。新建作品时手选画幅或风格优先。已有作品切换模板只影响后续指导。用户要求只借鉴部分手法时优先满足用户要求。

随包设计模板的 `references/design.md` 和 `examples/remix.md` 与正文合并后总计不超过 4000 字。个人副本把这些内容保存在一个可编辑的 `SKILL.md` 中。画件由导演通过修改卡放入作品，标题、副标题、主体和节拍保存在参数里。确认后源码随作品保存，可以离开原模板库播放。`.ltpack` 只交换画件与风格包。

### 用户本地覆盖与新增

将技能放入下列目录，随后在设置中重新加载技能，或重启应用。

```text
<configDir>/skills/linetest-director/<skill-name>/
├── SKILL.md
└── references/
    └── <topic>.md
```

- 默认 `<configDir>` 为 `~/.linetest`（调试时可通过 `LINETEST_CONFIG_DIR` 重定向至临时目录）。
- 同名 `<skill-name>` 会覆盖内置版本。新增的技能进入导演技能目录，可用 `inspect_work` 的 `skill` 参数读取。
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
- 如需查阅字段参数，请调用 `inspect_work({ skill: { name: 'finance-explainer', file: 'metrics-cheatsheet.md' } })`。
```

---

## 3. 编写高质量导演技能的 5 条经验

1. **保持 `description` 短小精准**：宿主只把所有技能的“名称：描述”目录注入首轮上下文，描述要让导演一眼判断“什么时候该读这份技能”。
2. **正文与查表分离**：把工作流原则与硬红线写在 `SKILL.md`（建议控制在 80–150 行内），把参数表、配色配方与示例 JSON 放到 `references/*.md`，让导演按需分页读取，避免污染对话上下文。
3. **坚持对话主导原则**：技能文案不得指示导演绕过修改卡、不得向普通用户暴露内部工具名或技能文件名。
4. **明确可验证的成片标准**：尽量写可量化的约束（如“开场 3 秒内出现主体”“字幕不超过 2 行”“单镜头最长静止 ≤ 6 秒”“导出前用 `preview` 抽检首中尾帧”）。
5. **用真实导演实测**：改动或新增技能后，请按 [测试规范](../standards/TESTING-STANDARDS.md#4-真实-ai-导演端到端验收口径) 启动隔离配置的真实桌面端，用自然语言驱动真实模型完成整条成片导出并视听核验。
