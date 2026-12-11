# Linetest 导演技能包

本目录是导演提示词与技能的唯一来源，内容由负责人撰写，代码只负责读取。

- `prompts/system.md`：内置导演的系统提示，替换 Pi 默认提示；`{{SKILLS}}` 由宿主替换为技能目录（每行“名称：描述”）。
- `prompts/first-turn.md`：外部智能体（Codex、Claude 等）新会话首轮附带的说明。
- `prompts/permission-approval.md` / `permission-auto.md`：权限档位提示，首轮及档位变化时附带。
- `<技能名>/SKILL.md`：遵循 Agent Skills 格式，frontmatter 含 `name` 与 `description`；正文与同目录 `references/*.md` 经 `read_skill` 工具按需返回。

用户可在 `<配置目录>/skills/linetest-director/<技能名>/SKILL.md` 放置同名技能覆盖内置版本，或新增技能。
