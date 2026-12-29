# Linetest 导演技能包

本目录是导演提示词与技能的唯一来源，内容由负责人撰写，代码只负责读取。

- `prompts/system.md`：内置导演系统提示，`{{SKILLS}}` 由宿主替换为技能目录（每行「名称：描述」），必须保留。
- `prompts/first-turn.md`：外部智能体新会话首轮说明，规则与 `system.md` 对齐。
- `prompts/permission-approval.md` / `permission-auto.md`：权限档位提示，各 1 行。
- `<技能名>/SKILL.md`：Agent Skills 格式；正文与同目录 `references/*.md` 经 `inspect_work` 的 `skill` 参数按需返回，例如 `{ "skill": { "name": "packaging", "file": "templates.md" } }`。

## 维护约定

1. **按职责拆分**：宿主扫描本目录下的全部 `<技能名>/SKILL.md`，一个技能只管一件事。题材技能写这类片子特有的做法，手艺技能写跨题材的做片标准，能力技能写工具用法。新增技能时同步 `prompts/system.md` 与 `first-turn.md` 的读取路线，并在 `skills-loader.ts` 的 `BUILTIN_SKILL_META` 登记设置页显示名。参数表和示例放进该技能的 `references/`。
2. **frontmatter**：文件以 `---` 开头，含 `name`（与目录名逐字一致）和 `description`（客观触发句「当用户……时读」）。`description` 含 ASCII 冒号加空格或以 `[{}[]&*!` 开头时用双引号包裹；中文全角冒号无需引号。
3. **单一事实来源**：每条规则只在一个文件定义，其他处一句话引用。
   - 配乐、闪避、微音效：`voice-audio/references/audio.md`
   - 转场语义与时长：`packaging/references/effects.md`
   - 仿真手机与 App 界面：`ui-replica`
   - 秒级编排、修改卡、失败恢复：`timeline-basics`
   - 安全区与字幕带数值：`visual-design`；叠层避让实拍主体：`packaging/SKILL.md`
   - 旁白稿的主角、比方、重点、推进与口语：`script`
   - 主线、分段、逐拍表，以及几拍合成一段画面：`storyboard`
   - 画面代码的排版与避让：`custom-scene` 的「第一次就排对」
   - 每段画面的检查：`motion`；全片检查、独立审片触发与交付由 `review` 负责。只读审片员按 `film-review` 看画面、查疑点、反馈和复核
   - 开场：`opening-hook`；收尾：`closing`
   - 原理图解手法：`concept-visual`
   - 字号、配色、信息量与安全区：`visual-design`
   - 动效时长、缓动与节奏：`motion`
   - 旁白语速与念法：`voice-audio`
   - 音乐 MV 选段、视觉宪法、反节奏剪辑与歌词排版：`music-mv`
4. **不写具体案例**：通用技能里不放某个行业、事件或剧情的案例；示例用中性内容，文案走 `props`。
5. **篇幅克制**：写正向、可执行的方法，不堆「严禁/绝不」；字段枚举以工具 Schema 为准，不在文档里复述。
6. 文件为 UTF-8，非空，末尾保留单个换行。
