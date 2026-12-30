# Preload IPC、媒体协议与导演 MCP 工具总览

本文档汇总 Linetest 的三套核心进程边界协议：渲染进程 ↔ 主进程 Preload IPC、只读媒体协议 `linetest-media://`，以及主进程经内置 `stdio` 桥暴露给 AI 导演的 8 个秒级核心 MCP 工具。

> 权威类型与 Zod Schema 唯一定义在 `packages/contracts/src/`；本文档用于快速查表与边界理解。

---

## 一、Preload 安全桥（`window.linetest`）

`apps/desktop/src/preload/index.ts` 在 `contextIsolation: true` 下向渲染进程暴露窄桥 `DesktopBridgeApi`，所有入参与返回值均经过 `@linetest/contracts` 的 Zod Schema 严格校验。

### 1. 状态订阅与命令派发

| 方法                             | IPC 通道                   | 说明                                                                                                                                                                                                                    |
| -------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getSnapshot()`                  | `workbench:snapshot`       | 获取当前完整只读 `WorkbenchSnapshot`                                                                                                                                                                                    |
| `subscribeSnapshot(listener)`    | `workbench:changed`        | 订阅主进程推送的不可变快照更新，返回注销函数                                                                                                                                                                            |
| `dispatch(request)`              | `workbench:dispatch`       | 派发结构化 `DesktopRequest`（作品生命周期、审阅/定稿/批注、开机自检、本地模型下载/导入/迁移、模板目录刷新/换肤/插入/个人沉淀/`.ltpack` 导入导出、设置保存、对话消息、录音控制等；文件路径一律仅由主进程原生对话框产生） |
| `subscribeLinetestDesktopAction` | `workbench:desktop-action` | 订阅原生菜单/托盘触发的 `open_settings` / `start_capture`                                                                                                                                                               |

#### 打开请求的返回值

`dispatch` 只对打开类请求返回结果，由本次切换流程给出，不受并发切换影响。执行失败仍通过 Promise 拒绝传递，其他请求没有返回值。

| 请求 | 打开成功 |
| --- | --- |
| `open_work`、`create_work`、`open_course_episode` | `{ opened: true, target: { workDirectory, workId } }` |
| `open_course`、`create_course` | `{ opened: true, target: { courseDirectory } }` |

用户取消或确认期间作品已变化时返回 `{ opened: false }`。在同一课节内定位算打开成功。

新建作品的首句通过 `send_prompt` 的可选字段 `expectedWork: { workDirectory, workId }` 绑定目标，主进程派发前核对，不一致就拒绝，该字段不传给导演。首句确实没有送出时，界面显示原文供复制，不会发给别的作品。

#### 导演消息、引导与排队

通过 `dispatch({ type, ... })` 操作当前对话。内置和外接 ACP 导演使用同一组请求。普通消息载荷为 `{ text, selection?, references?, voiceNote?, skills?, attachments? }`，限制与类型见 [requests-session.ts](../../packages/contracts/src/ipc/requests-session.ts)。

| 请求 | 载荷 | 行为 |
| --- | --- | --- |
| `send_prompt` | 普通消息载荷 | 空闲时开始一轮，解除队列暂停。 |
| `steer_prompt` | `{ text }` | 本轮生成时补充纯文字，不停止当前回合。外接导演还在握手、尚未开始收流时，这条直接排到队首。 |
| `queue_prompt` | 普通消息载荷 | 生成中追加到队尾，真正发送时才处理正文中的路径、解析引用、语音批注、选区、附件和技能。请求到达时当前对话已空闲且队列未暂停，就直接按 `send_prompt` 发送。 |
| `remove_queued_prompt` | `{ id }` | 移除尚未发送的一条。 |
| `steer_queued_prompt` | `{ id }` | 将纯文字条目改为本轮引导，拒绝时保留条目。 |
| `send_queued_prompt` | `{ id }` | 空闲时取出指定条目，作为普通消息单独发送，可恢复暂停的队列。 |
| `cancel_prompt` | 无 | 停止当前对话的生成，暂停待发消息。 |

- 工作台生成中按回车或点发送键一律走 `queue_prompt`，草稿为空时只显示停止键。纯文字草稿可用 ⌘/Ctrl+Enter 直接走 `steer_prompt`，带附件、技能、语音备注、引用或选区时改为排队。已排队的纯文字条目可在输入框上方点「引导」，走 `steer_queued_prompt`。
- `session.queuedPrompts` 按发送顺序给出 `{ id, text, hasAttachments, skillCount, textOnly, createdAt }`。ID 由主进程生成，正文已脱敏，时间为 ISO 8601 UTC 字符串，附件正文和截图不进快照。`textOnly` 只判断内容是否可转为引导。旧快照缺少列表或 `session.queuePaused` 时默认 `[]` 和 `false`。
- `session.prompting` 表示当前对话正在生成。`session.queuedSteerCount` 只计本轮待送的引导。接受引导时对话流立即显示一次脱敏原话，不带内部标记。送达时减计数，不再追加消息。原段续写仍接在插话上方，回应插话的内容另起一段。内置导演通过 Worker 消费确认。
- 外接导演按每次 `initialize` 返回的 `_meta.steering.supported === true` 选择原生通道。每条引导依次请求 `_session/steering`，参数为 `{ sessionId, prompt: [{ type: "text", text }], _meta: { steering: { idleBehavior: "promptRequired" } } }`，禁止适配器自行开新轮。原生引导不会再附到工具回执。回合先结束时只等已发出的请求，未发出的顺延。`injected` 表示已接收。若适配器仍返回 `startedNewTurn`，按已经发送处理，停止继续插话，避免重复执行。`promptRequired`、`failed`、未知结果或请求报错时，这一条和后续引导按原序顺延。
- ACP v1 不推送 Codex 实际写入插话的通知。`injected` 后以新的 `messageId`、思考和正文切换或新工具调用作为后续生成的可观察边界，同一消息的增量仍续写旧段。旧工具状态更新不算新进展。正常结束时不重发已接收的引导。若停止、失败或断线，尚在请求中或已接收但未见后续生成的引导保留到暂停队列，供用户决定是否继续。此规则不能证明模型是否已执行具体要求。
- 未声明原生支持的外接导演只在新会话首轮收到工具回执说明。下一份 Linetest 视频或插件工具回执的 `content` 末尾用独立的「【用户补充】」文本块逐行列出原话。成功、工具报错、参数校验失败均保留原正文和结构化结果。stdio 桥成功写出 MCP 结果后才确认，取消、写出失败或断线不消费引导。
- 每轮结束后，未送达的引导按原序放到普通队列最前，转为新回合时沿用聊天中原来那条消息的 ID 并移到上一轮回复之后，不再追加同一句话，耗时从转入时刻算起。已处理请求卡的回执优先，仍按原策略逐条送出。正常结束后才自动发下一条普通消息，每条单独成轮。停止或失败后，卡片回执不会解除暂停。手动发送普通消息或选发排队消息后恢复，发送前准备失败的条目保留供重试。
- 队列只存在于主进程内存，未发送条目不写入作品、SQLite 或转录。内置导演切换对话后，后台回合继续消费原对话队列。外接 ACP 连接只绑定一条对话，切换对话时随原运行时销毁队列。同一对话的意外断线可在手动重连时恢复暂停队列。删除对话、关闭作品、重置或更换导演时清空对应队列。
- 条目不存在时提示「这条排队消息已发送或已移除」。内容不可转为引导时提示「只有纯文字消息可以改为引导，请移除附件、技能、语音备注、引用或选区」。没有可接收引导的回合时提示「当前对话没有可插话的回合」，有待答澄清卡时提示「请直接回答当前澄清卡」。生成期间选发普通消息，内置导演提示「请等待本对话的当前回合结束」，外接导演提示「请等待当前回合结束」。

主导演（内置导演与外部 ACP MCP 桥共用）持有四把子智能体编排工具：`orchestrator_capabilities`、`delegate_task`、`task_status`、`task_cancel`。`orchestrator_capabilities` 列出全部已配置内置模型与已探测的本机外部 ACP 通道，不暴露密钥与本地路径。`delegate_task` 拉起独立运行的子智能体（同一作品最多并发 6 个），支持 `mode: "wait"`（同轮等待结论，超时或取消时自动升级为异步唤醒）与 `mode: "async"`（默认，完成后自动合并结果并向发起对话入队 `subagentWake` 唤醒主导演继续下一轮，界面不渲染为用户气泡）。子智能体仅获得当前作品只读工具（`inspect_work`、`inspect_media` 只读子集、`preview_canvas`，内置子智能体按配置可选只读联网），工具清单同步隐藏 `inspect_media` 被禁用的导入、场记与重试参数并在运行时继续由只读门禁拦截，拒绝任何写入、导入、修改卡提交或递归委派。对 Codex 只读子智能体，宿主额外在隔离临时目录生成精简基础指令并经 `CODEX_CONFIG` 禁用全局插件、Apps、钩子、无关内置工具、除 `linetest` 外的全局 MCP（仅按表名禁用，不读取凭据）与全局编程技能，使只读边界与基础上下文隔离和 Pi 保持一致。

委派 `role: "review"` 时，内置和外接子智能体都会收到工作台当前的 `film-review` 技能。内置技能在增量复查时只发送 `film-review/references/recheck.md`，参考文件不可用或用户覆盖该技能时保留完整正文。主导演在 `review` 中按任务类型决定是否委派，初稿或复杂动作、运镜大改时初审一次，有明确修复再复查一次。用 `continueTaskId` 复查时默认沿用原角色，用户在详情中追问也保留该角色。历史问答只带文字，复查必须重新取图。模型不支持图片、只收到体检结果或只有视频路径时，交回的审片意见标为仅作结构审阅。不要把生成 MP4 当作已观看或试听。

首次委派看生效版全片时，在 `delegate_task` 中传 `role: "review", overview: true`。支持收图时工作台经只读 `preview_canvas` 请求一张覆盖全片的分镜（`strategy: "uniform", sampleCount: 12`），随第一条消息交给模型，保留实际帧号、时间和诊断。取图失败仍可自行取证。该选项与追问、增量复查互斥。仅检查局部、待审画面或文字时不要传，默认不自动看全片。

重开作品后主导演可从 `orchestrator_capabilities.latestReview` 取回本对话最近委派的审片任务号、标题、目标和标签。只返回仍可续接的已完成任务，缺少记录、该次失败或同线程已有用户追问时省略，不附带任务正文、结论或工具记录。

局部修改后用 `delegate_task` 的 `continueTaskId` 追问同一对话里该线程最后一次已完成的 `review` 任务。传 `recheck: { rangesSec: [[2, 2.8], [5, 5.6]] }`，按新版作品时间给出一个或多个左闭右开区间。`write_scene`、`edit_timeline` 与 `speak_narration` 提交生效或待审修改卡时，宿主会对照修改前后的整数时间轴自动在回执顶层返回 `changedRangesSec`（含波纹平移、删除片尾衔接窗、转场接口与受变量影响的片段，且保证每段在有理帧率下可直接通过 `recheck` 边界校验；涉及全局画幅/视觉主题/帧率/全局混音变化、被定稿锁阻挡或无渲染变化时省略），供主导演直接复用或按动作起落进一步收紧。可在 `recheck` 内指定 `aspectRatio` 和互斥的 `cardId`、`planId`，默认生效版。已自动接受的卡按发起对话转回正式时间轴。不能确定范围或为全局变更时省略 `recheck` 按普通追问扩大检查。旧版本时间码越界或区间无帧时拒绝启动。

- 增量复查只带上轮任务与文字结论。支持收图时，工作台在模型开始判断前通过只读 `preview_canvas` 取新版首批画面，逐组附图片和实际时间。每处含紧邻的前后帧和中间帧全景、区间分镜。每批最多两处，共用 16 帧预算。其余批次及首批失败时的原参数交给审片员自行调用，可以再放大局部、补帧。纯文字通道不预取画面。工具轨迹记录本轮取样和摘要，图片字节不写进文本或任务历史。
- 工作台只按本轮同一目标、同一画幅实际返回给模型的图片帧号核对时间覆盖。区间按帧数分为三段，每段至少一帧，不足三帧时要看全，片中区间两侧约四分之一秒内各需一帧。片头片尾没有相邻画面的一侧免查。漏看时在结论前列出证据不足的区间，混用投影或画幅、复查期间作品或待审投影变化时标记无法确认。取样齐全只说明有对应画面，判断动作是否合理仍由审片员完成。

`continue_assistant` 供用户在子智能体详情侧栏手动追问，沿用原目标与只读工具，仅带入同一 `threadId` 内已完成的问答，不主动唤醒主导演。`stop_assistant` 与 `task_cancel` 均会立即中止运行中的子智能体并取消其待发送的自动唤醒。

子智能体任务、思考与工具轨迹按对话写入索引库的 `assistant_tasks` 表，在快照 `session.assistantTasks` 中返回。运行中通过内存态推送实时正文、进度摘要与工具轨迹，重开作品时将遗留运行态标为已停止，删除对话、清空历史或关闭作品时统一中止并清理唤醒定时器。

外接 ACP 的正文与思考增量按到达顺序显示。资源链接保留名称和受支持的地址，文本资源超过 65,536 字符时显示截断提示。图片、音频和二进制附件只记录文字说明及可用地址，二进制字段和 data URI 不进入历史。对话中的本机媒体只能通过当前作品的素材 ID 读取。图片和音频复用素材读取缓存，视频走只读媒体协议。右键菜单与内容选择不派发剪辑命令。

`reveal_asset` 只接受 `assetId`，主进程从当前作品清单解析路径并核对文件。已导出的成片仍通过 `reveal_exported_file` 和已完成的导出任务 ID 定位。消息正文中的路径不会直接交给系统打开。

### 2. 只读媒体、分析与试听查询

工作台播放与拖动直接在双缓冲文档中显示合成帧。首次命中内置族名时按字体目录加载与导出相同的 WOFF2，等待期间保留上一帧。父窗口只向禁脚本的预览文档注册已解码字库，等该文档完成排版再切换。字库加载失败时报告错误，不显示系统替代字。画布宿主在执行代码画面前也会等待字体。

仅在用户附加含内置字体的画布选区时，`renderFilmPreview({svg, aspectRatio})` 经 `workbench:film-preview` 请求离屏页生成 PNG 引用图。独立 SVG 图片不能继承预览文档的字体。框选时，渲染进程按原图像素裁出局部，`selection.image` 只包含框内画面，`selection.region` 仍以完整帧宽高为基准。截图失败时只保留选区信息。

| 方法                                                              | IPC 通道                                                                | 说明                                                                                               |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `readAsset(assetId)`                                              | `workbench:asset`                                                       | 读取小体量音频/图片资产二进制                                                                      |
| `readAssetUnderstanding(assetId, includeKeyframes?)`              | `workbench:asset-understanding`                                         | 读取素材理解详情（图片与逐镜构图、可用区间、画质、转写、干净句段、场记与关键帧，不含敏感系统路径） |
| `readVideoProxyIndex(assetId)`                                    | `workbench:video-proxy-index`                                           | 读取 720p 短 GOP 代理的源帧映射索引                                                                |
| `reportProxyDecodeFailure(report)`                                | `workbench:report-proxy-decode-failure`                                 | 上报渲染层代理视频解码失败，触发主进程哈希校验与自愈或回退原件                                     |
| `readProjectCover(kind, directory)`                               | `workbench:project-cover`                                               | 读取作品或课程封面，单集可附带正式时间轴的 `durationTicks`                                                                    |
| `listCaptureWindows()` / `readCaptureEvents(assetId)`             | `workbench:capture-windows` / `workbench:capture-events`                | 枚举可录制单窗口及读取归档录屏的点击事件旁车                                                       |
| `readCustomScene(scenePath)` / `readCustomSceneSource(scenePath)` | `workbench:custom-scene` / `workbench:custom-scene-source`              | 读取编译后或源码态自定义画面                                                                       |
| `readHtmlLayout(request)`                                         | `workbench:custom-scene`                                                | 按布局摘要读取 `html` 运行时离屏元素坐标测量结果                                                   |
| `previewSpeechProfile(profileId, sampleText?)`                    | `workbench:preview-speech-profile`                                      | 试听已配置配音档（返回 44 字节头标准 WAV 或宿主归类失败原因）                                      |
| `previewAudioPreset(kind, presetId)`                              | `workbench:preview-audio-preset`                                        | 试听内置底乐（`bgm`）或音效（`sfx`）预设                                                         |
| `recognizeVoice(input)`                                           | `workbench:recognize-voice`                                             | 执行“对导演说话”录音识别（优先本地 MCP，云端须经显式授权）                                         |
| `intakeComposerFiles(input)` / `savePastedImageAsset(input)`      | `workbench:intake-composer-files` / `workbench:save-pasted-image-asset` | 接入对话拖入文件或剪贴板参考图                                                                     |
| `preflightExport(aspectRatios?)`                                  | `workbench:preflight-export`                                            | 执行导出前检查（排版、遮挡、模板版本、素材授权与构图告警）                                         |
| `readBuiltinProviderCatalog()`                                    | `workbench:builtin-provider-catalog`                                    | 读取随包离线内置导演厂商与模型目录快照                                                             |
| `fetchBuiltinProviderModels(input)`                               | `workbench:fetch-builtin-provider-models`                               | 通过隔离 Worker 拉取指定内置导演账号的可用模型列表（入参/出参经 Zod 校验且密钥脱敏）               |
| `getPathForFile(file)`                                            | （同步 `webUtils.getPathForFile`）                                      | 仅从系统拖放的真实 `File` 提取本地路径                                                             |

---

## 二、只读媒体协议（`linetest-media://`）

由 `apps/desktop/src/main/app/` 注册，专供预览窗与离屏窗按 HTTP Range 流式读取本地受控视频与音频：

- `linetest-media://proxy/<assetId>?g=<n>`：读取 720p 短 GOP 预览代理；查询参数 `g` 为递增加载代数，用于绕过 Chromium 媒体缓存。
- `linetest-media://asset/<assetId>?g=<n>`：在代理未就绪或解码失败时按原件物理身份核验后流式回退读取。
- `linetest-media://guide/<guideId>?g=<n>` 按模板库登记的 ID 流式读取同目录的 `preview.mp4`。不要求打开作品。主进程检查真实路径、文件身份和媒体头，替换文件后更新版本号。
- **错误响应约定**：非 `2xx` 响应体固定为空，宿主归类的 ASCII 错误原因放在 `X-Linetest-Media-Error` 响应头（已通过 `Access-Control-Expose-Headers` 暴露）。

---

## 三、导演核心 MCP 工具集（8 个）

内置导演与外部 ACP 会话共用这套剪辑协议。主进程经 `apps/desktop/src/acp-bridge/` 对接外部会话，插件扩展和联网查证能力单独计数。字段类型与可选项以 `packages/contracts/src/agent/tools/` 和会话实际公布的 Schema 为准。

**外接 ACP 权限**

- `session/request_permission` 在全部档位自动选 `allow_once`，不弹权限卡，不记住授权。没有安全的单次选项时拒绝。命令交给智能体自身沙箱，宿主不解析命令文字。授权可让命令在沙箱外执行，只应接入可信智能体。Linetest 工具仍由工具桥校验。
- 结构化文件操作合并同轮同一调用的 `locations`、diff 路径及 `rawInput` 中的文件字段。与文件代理一样，按真实路径禁止修改、移动或删除作品的 `linetest.json`、`.linetest/`、`.pi/`，禁止读写 `~/.linetest/config.json`。作品内外其他普通文件允许读写、删除与移动。`scenes/.staging/` 下必须用新文件名提交画面源码并转为修改卡。
- 拒绝时显示系统说明，优先选不中断的 `decline`，在下一次宿主工具回执中附上 `permissionNotice`。若适配器因此返回 `cancelled`，同一用户回合最多通过 `session/prompt` 补发一次系统说明。用户主动停止或连接关闭后不补发。
- 外接导演的 `approval_required` 等待修改卡审阅，`auto_accept_edits`、`auto` 和 `full_access` 自动接受符合条件的修改卡。自动接受仍先落盘提案再接受，但只在判定结束后推送一次快照，界面不会看到中间的待审状态。接受后的卡以 `autoAccepted` 记录方式：`true` 为自动（对话中隐藏），`false` 为人工（始终保留），缺失为旧记录（按当前档位推断）。所有档位均保留定稿锁、澄清与素材导入校验。


导演用秒（`sec`）表达时间，允许小数。宿主转换为工程的整数时间基，按有理数帧率定位源帧。`inSec`、`outSec` 和 `framesAtSec` 属于原素材，入轨的 `atSec`、画布抽帧和章节位置属于作品，`durationSec` 表示时长。画面函数的 `timeSec` 从本片段开头算。

### 1. 看作品与素材

**`inspect_work`** 空参返回画幅、各轨秒级片段、已登记素材（时长、尺寸、可用时附一句 `visualNote`）、授权目录、音色与批注。
仅当音色 ID 匹配该驱动的内置预设且名称可安全公开时，`outline.inventory.speechProfiles[]` 才返回 `voiceLabel`。缺省时不能从 ID 推断性别。

- `clipIds` 查片段详情、当前候选、定稿锁与词戳。`path` 读指定作品画面源码。
- `skill: "explainer"` 读技能正文，`skill: { name: "packaging", file: "templates.md" }` 读该技能下的参考文件。
- `templateQuery` 检索可选画件与风格包，`templateId` 核对详情。空参返回的 `outline.templateContext.guide` 提供创作指导和可选的 `design`（内置画件 `componentId`、风格包 `styleKitId`、建议画幅 `aspectRatio`）。两种导演每轮只收到选中版本的摘要标识，正文按需读取。没有当前标记时停用历史指导，模板不能授予权限或改变工具边界。
- 桌面端用 `save_creative_guide`、`delete_creative_guide` 管理个人库，`refresh_template_catalog` 也会重读手写模板。选择器传 `guidesOnly: true` 时只重读个人和内置创作模板，跳过画件的缩略图预热。快照的 `creativeGuides` 可附带本机缩略图、`previewRevision` 与内置模板的只读标记 `builtin: true`。来源由宿主确定，保存请求不得指定来源或覆盖内置条目。`save_creative_guide.preview` 省略时保留原预览，传 `null` 移除，上传时传不超过 32 MB 的 MP4 字节。`create_work.guideId` 和 `set_creative_guide.id` 由宿主按 ID 解析并保存完整指导和设计引用。新建时显式画幅和风格优先，已有作品切换模板不重设主题和混音。传 `id: null` 解除创作模板，保留风格包。副本与本机库不匹配时，`guideRequiresApproval` 提示逐项确认。
- `save_work_as_style_kit` 保存正式作品的视觉主题和人声闪避参数，未写进作品的建议沿用所选风格包或题材默认值。模板包只交换画件和风格包。

**底乐拍点**　`outline.bgmBeats[]` 按成片起点排序，默认列出可听轨道上的底乐，最多 8 段。没有匹配片段时省略。若 `bgmBeatsTruncated` 为真，可用 `bgmClipId` 单查。指定保留原声的视频片段或已抽出的音轨时才按需本地检测，不重跑镜头或转写。指定普通音频片段也可查询。

- 每段含 `clipId`、`assetId`、`startSec`、`endSec` 和 `status`。时间按成片绝对刻度换算，秒保留三位小数，含起点、不含终点。写画面时要减去画面片段的成片起点。
- `ready` 返回播放速度下的 `bpm` 和 `beatsSec`。循环只列查询起点起一轮，后续各轮加 `repeatEverySec`，在 `endSec` 前停止。内置预设按 WAV 指纹识别，已知小节时附 `beatsPerBar` 和 `downbeatsSec`。108 和 116 BPM 预设每 16 秒重新起拍，末小节不完整。
- 每段最多 64 拍，`truncated` 为真时用 `beatFromSec` 指定下一次查询的成片起点。实测节拍只覆盖检测到的部分（默认检查源音轨前 180 秒），不推算后续拍点或小节。原素材的 `inspect_media.audio.beats` 仍为源刻度。
- `analysis_unavailable` 表示尚无可用分析，`no_beats` 表示没有可用拍点，`unknown_duration` 表示循环周期无法确定，`unsupported_playback` 表示倒放或定格。音轨混音目前只支持正向原速，变速投影标记 `timingOnly: true`，仅供排时。

**`inspect_media`** 以 `assetId` 查素材详情。分析缓存与导演视图的对应关系如下。

| 分析结果                   | 导演如何使用                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| 逐镜画质与 `usableRanges`  | `usableRangesSec` 给出稳定候选区间，可将入出点用于 `place_media`。未评估与已评估但没有可用区间要区分。 |
| 转写与 `cleanSegments`     | 返回 `[{ inSec, outSec, text }]`，过滤口癖、重复及长气口。保留原始转写，剪辑前核对上下文。             |
| 图片和镜头的 `composition` | 结合人脸、主体、文字和留白选焦点与叠字位置。没有构图数据时不能推断没有人脸。                           |
| 接触表与原片               | 视频接触表每格 480×300。`framesAtSec: [1.5, 4.0]` 抽高清原片帧，图片可直接查看。                       |
| `visualNote`、`shotNotes`  | 看图后可随请求缓存整份素材与逐镜场记。`query` 跨素材搜索台词和场记。                                   |

`folderId` 与 `relativePath` 配合读取授权文稿或图片；对本机外接 ACP 通道，查询授权目录内的音视频文件也会直接返回经核验的 `localPath` 与媒体类型，便于模型用自有工具只读分析。`importFrom` 导入授权本地或插件素材，也可经生成插件生图入库。入库与放上时间轴是两步，授权和生成确认仍由宿主执行。

#### 本机外接 ACP 的素材 `localPath` 与参考素材落盘目录

- **读取已有素材（`localPath`）**：对本机外接 ACP 通道（含外接子智能体），`inspect_work({})` 会在 `outline.inventory.assets[*].localPath` 与 `outline.inventory.authorizedFolders[*].path` 中提供经宿主实时核验的磁盘绝对路径，`inspect_media`（按 `assetId`、`folderId+relativePath`、`query` 及 `importFrom`）同样附带 `localPath`。外接模型可直接用自有声音分析、歌词/频谱分析或视觉工具只读分析原件，无需用户手动复制路径。内置云端导演保持关闭，绝不向远端云接口外发本机用户路径；系统报错与第三方插件输出继续严格脱敏。
- **回流自生成媒体（`referenceFolder`）**：`inspect_work({})` 返回 `outline.referenceFolder = { folderId: "work_references", path }`，其中 `path` 是当前作品 `assets/参考图/` 的绝对路径。首次查询带素材的大纲时创建目录。若目录被链接或普通文件占用，省略该字段。固定授权不写入授权清单，也不在输入框的可撤销授权列表中显示。

将自有工具截图、生成的图片、视频或音频（`.png/.jpg/.jpeg/.webp/.mp4/.mov/.webm/.wav/.mp3/.m4a/.aac/.ogg/.flac`）保存到该目录后，用下列参数调用 `inspect_media`。入库后原件仍在原位，作品按相对路径引用，再经 `edit_timeline` 修改卡落轨。

```json
{
  "importFrom": { "source": "local", "folderId": "work_references", "relativePath": "主页.png" }
}
```

- `outline.inventory.authorizedFolders` 沿用授权目录扫描限制，最多下探 6 层，列出 1000 个文件，超出时标记 `truncated`。只接收独立普通文件，拒绝路径穿越、链接、隐藏项和敏感文件名。
- 参考素材目录里的普通文件可新增或更新，不产生画面修改卡。通过 `fs/write_text_file` 保存支持的图片、视频或音频时，`content` 传标准 Base64 文本，宿主核对文件魔数头后解码落盘（拒绝伪装脚本或文本）。外部工具自行写盘的字节不经过文件代理。素材入库仍按授权目录规则校验。

### 2. 画面、剪辑与声音

`inspect_work` 的 `outline.fonts[]` 返回 `id/name/usage/weight/fallback`。用 `edit_timeline` 的 `{ "op": "set_style", "visualTheme": { "fontFamily": "smiley-sans" } }` 选择。可用 ID 见[字体目录](../../packages/contracts/src/work/film-fonts.ts)。ID 就是 CSS 族名。HTML、SVG、Canvas 2D、Three.js 的 `ctx.theme.fontFamily` 与 `ctx.fonts["smiley-sans"]` 提供含回退的 CSS 字体栈，例如 `ctx.ctx2d.font = "400 48px " + ctx.fonts.inter`。直接写 CSS 时请带上回退族。

**`write_scene`** 用 `{ runtime, code, props?, track?, atSec?, durationSec?, clipId?, transitionIn? }` 提交原创画面。也可传 `templateId` 和 `props` 复用画件。返修指定 `clipId`，可传 `edits: [{ find, replace }]` 代替整段 `code`，每项须在当前源码中逐字匹配且只出现一次，任一项不符则整次不生效。`runtime` 等未传字段沿用当前片段。文件名与候选 ID 由宿主分配。同一对话中，同一片段在用户两次发言之间最多返工 3 次，超出后被拦截，须经 `ask_user` 的 `confirm` 请用户决定。`main` 省略 `atSec` 顺接末尾，`overlay` 避碰分轨。

- Canvas 2D 内置 ActRig 0.7.5。支持用 `defineHuman` 配置身高、体重、头身比、肩宽、臂展、腿长比与肌肉/体脂体型，或继续用 `defineCharacter` 定义外观，并将同一个 `actor` 传入 `locomotion`、`jump`、`plantFeet`、`sequence`/`resolve`、`sample` 与 `inspect`。不同体型复用动作可用 `retargetMotion`。用 `projectPoint` 对齐场景与角色的正交相机，用 `distanceCm`、`centerOfMass` 与 `massProperties` 计算间距、重心及负重惯量。全长平衡跑（`gait: 'run', balance: true`）支持片头片尾平稳等待、中途停顿原地转身、164°–180° 发卡弯折返与快速原地转身。接球用 `gripBall` 配 `drawActors` 的 `ball`；抓直立杯用无状态逐帧连续投影 `gripCup` 配 `drawActors` 的 `cups`（须始终传入当帧 `sample` 基础姿势）；自绘人物仅叠加高精手部可传 `handsOnly`。用 `inspect_work({skill:{name:"custom-scene",file:"actrig.md"}})` 获取动作表。将动作名、原创关键帧对象或两者的数组放入 `props.actrig`，在 `setup(env)` 中用 `env.motion.actrig.resolve(env.props.actrig)` 解析，在 `renderFrame(ctx, action)` 中用 `ctx.drawActors([ctx.motion.actrig.sample(action,ctx.timeSec)])` 透明叠加到画布。片段间默认过渡 0.3 秒，承接位置与朝向。所有人物一次绘制时共享深度。预览、跳帧与导出使用同一宿主。
- `write_scene` 对含 `props.actrig` 或源码含 actrig 的 Canvas 2D 画面，在隔离的首帧与中点试跑中检查实际采样的动作与 `gripCup`/`gripBall` 道具接触诊断。包括 setup 内临时生成的轨道，按内容、人体比例、体型与缩放去重，最多 8 组，超过时提示 `ACTRIG_SCAN_SKIPPED`。未采样时仍检查显式传入的动作。无法解析时不创建修改卡。关节不可达、穿杯、碰撞、滑步等通过 `diagnostics` 返回代码、动作内时间、部位和修复建议。单段超过 30 秒或 2000 个关键帧会返回 `ACTRIG_SCAN_SKIPPED`。场景内自行变速、多人之间的接触、道具与遮挡仍需预览验证。
- `html`、`svg`、`canvas2d`、`three` 支持现代 HTML5/CSS3、SVG、Canvas 2D 与 Three.js。没有视觉标签与样式白名单。宿主隔离画布，规范化标记、隔离样式并禁用 CSS 自动动画和过渡。`evalFrame` 由帧和固化数据决定，禁止挂钟、真随机、异步定时器、网络、外部模块和宿主环境依赖。
- `lt-asset://<assetId>` 是作品素材引用。HTML 的 `<img>`、`<video>`、SVG 的 `<image>` 和 CSS `url()` 可直接嵌入图片与同步视频帧。`ctx.asset(assetId, { inSec, outSec, speed, loop })` 生成使用 `in`、`out`、`speed`、`loop` 的地址。`{ atSec }` 生成 `?at=…` 定格，优先于区间播放。这里的 `atSec` 指源片时间。
- 宿主按片段进度计算 `sourceFrame`，预览取代理帧，导出取原片对应帧。内嵌只提供画面，原声另行编排。Canvas 2D / Three.js 在准备阶段通过 `env.assets.loadImage(assetId)` 或 `env.assets.loadTexture(assetId)` 取图片与纹理，与视频混排可用 HTML/SVG 或叠层。详见 [ADR-0008](../architecture/adr/0008-unrestricted-canvas-and-inline-media.md)。

**`edit_timeline`** 用 `{ summary?, ops: [...] }` 编排，按 `op` 区分操作。工具桥先将已知别名换成正式字段，二者同时出现时以正式字段为准。例如 `place_media.startSec` 转为 `atSec`，底乐和音效的线性 `volume` 换算为 `gainDb`。操作对象、`bgm` 和 `sfx[]` 中其余未知字段会返回所在路径、字段名和可用字段。撤回使用独立形式 `{ withdrawCardId, reason }`，待审卡撤回与已接受卡的撤销以回执为准。

| 操作                                       | 参数与行为                                                                                                                                                                                                                                      |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `place_media`                              | `assetId` 指定素材。按需带 `inSec`、`outSec`、`durationSec`、`atSec`、`track`、`keepAudio`、`zoom`、`colorGrade`、`transitionIn`。静态图片默认 `ken_burns` 焦点缓推，`zoom: { scale: 1.12, target: "face" }` 可对焦人脸，`"subject"` 对焦主体。 |
| `update_clip`、`split_clip`、`remove_clip` | 修改、拆分、删除片段。`update_clip` 改 `inSec` 或 `outSec` 时可传 `ripple: true`，按实际播放时长差平移同一主画轨上原尾点之后的片段。与删除补位共用定稿占位和挂靠规则。`ripple` 与 `atSec` 互斥。`remove_clip` 可用 `ripple: true` 前移补位。                                                                                                                                                                        |
| `set_audio`                                | 指定 `bgm.presetId` 或 `bgm.assetId` 时新增底乐，`bgm: null` 清空。省略来源可修改已有底乐，`gainDb` 作用于全部，`fadeInSec` 和 `fadeOutSec` 分别作用于最早开始和最晚结束的片段，最长为片段时长。一项可包含 `bgm`、`sfx: [{ sfxId, atSec, align? }]` 与 `ducking: true` 人声闪避。`align` 默认 `start`，选 `peak` 让重音落在指定时刻。                                                                                                                                                                       |
| `set_style`                                | 设置作品标题 `title`、画幅、`styleKitId`、整片 `colorGrade` 或 `defaultTransition`。整片调整自动跳过定稿片段。大纲的 `titleSource` 为 `user` 时，改标题须带 `titleByUser: true`，只在用户明确要求改名时使用。课程课节的标题不能在这里改。                                                                                                                                                    |

`inspect_work` 传 `sfxQuery` 可按分类、名称、使用场景、来源或情绪搜索音效，空格分隔多个关键词。`soundEffects` 最多返回 35 条，含 `sfxId`、`durationSec` 和实测 `peakSec`。

代码画面的 `ctx.motion` 按绝对时间采样，跳帧不依赖前一帧。

- `spring(timeSec, startSec, { preset?, stiffness?, damping?, mass?, durationSec?, from?, to? }?)` 默认从 0 到 1。预设 `gentle / snappy / bouncy` 的刚度均为 100，质量均为 1，阻尼依次为 20、16、10，默认 `snappy`。显式物理参数须为有限正数，逐项覆盖预设。省略时长时按物理曲线继续采样，指定非负秒数时将落定时间缩放到该时长，到点保持终值，零秒立即切换。旧版 `spring(elapsedMs, config?)` 保持毫秒语义。
- `measureSpring({ preset?, stiffness?, damping?, mass? }?)` 返回自然落定秒数，取误差包络进入行程 ±0.5% 后不再超出的保守时间。
- `interpolate(value, inputRange, outputRange, { ease?, clamp? }?)` 要求两组等长有限数值，至少两个节点，输入严格递增。`ease` 默认线性，可传一个缓动名或每段一个名称的数组。默认夹住两端，`clamp: false` 沿首尾段线性外推。

转场显式指定 `easing: "spring"` 时统一使用无过冲的临界阻尼 `gentle`，从窗口起点到最后一个可见帧归一化时间和实际行程，末端速度降至零，末帧进度严格为 1。单帧窗口直接显示后镜。省略时 `whip_pan / blur_dissolve / light_leak / film_flash / zoom_through` 保留各自包络，其余沿用 `smooth`。显式 `easing: "snappy"` 仍是三次缓出。

`place_media` 和 `write_scene` 都可在新镜上给 `transitionIn`。例如 `{ kind: "whip_pan", durationSec: 0.4, sfx: "whoosh", audioLeadSec: 0.3 }`。宿主配对同轨前镜，按声画偏移处理 J-cut（后声先入）或 L-cut（前声延续），按每条音效的实测峰值提前起音，让重音落在画面转场的中点。顺接转场从切点开始，后镜从第一帧起正常播放，前镜若是手写代码画面，转场窗口内 `localFrame` 与 `timeSec` 继续递增，`progress` 保持为 1，`totalFrames` 不变，模板和其他前镜仍停在最后一帧；J-cut 与 L-cut 的声画偏移仍相对切点计算。可按转场选择 `direction`，其他类型包括 `blur_dissolve`、`zoom_through`、`fade` 与 `light_leak`。

**`speak_narration`** 接收 `{ items: [{ text, secondaryText?, atSec?, clipId?, emotion?, speed? }], voice?, syncVisualTrack? }`。一步新建或修改旁白、合成语音并对齐词戳。`clipId` 指向原句，`syncVisualTrack` 可使主画随实长调整。以回执核对实际区间与失败句。

剪辑仍经修改卡或整片方案审阅。按权限档位等待或自动接受，以宿主回执判断是否生效。`blocked_by_lock` 禁止继续改动被定稿的内容。自动接受不扩大目录、凭据或素材授权范围。

### 3. 试看、协作与交付

- **`preview_canvas`** 传 `atSec: [1, 5.5]`、`clipId` 或 `rangeSec: [0, 12]` 看高清画布帧或分镜胶片，检查排版、遮挡和切点。单次最多取 16 帧。超额的 `atSec` 先排序去重，再按下标均匀抽取并保留首尾。`sampleCount` 超额按 16 处理。回执的 `sampleNotice` 列出原请求数量与实际采样秒数。`video: true` 生成不超过 30 秒的带混音 MP4 小样。`motionCheck: true` 配合 `clipId` 或 `rangeSec` 逐帧低分辨率体检（需单独调用）。片段或指定范围最多检查 30 秒。按片段检查时，在作品内额外读取前后各一帧，截断时只补前帧，`rangeSec` 和 `checkedFrames` 包含补帧。相邻帧亮度差超过 24 个灰阶的像素占比达到 10%，且达到前后各至多 5 对帧变化占比中位数的 4 倍时，判为突变。宿主转场内及跨入、跨出窗口的帧对只与同一窗口内的帧对比较，仅有 1 至 2 对参照时取最大值，无参照时按 40% 判断。有同窗参照时，进出边界变化达到 80% 且达到参照值的 2 倍也计为突变。无转场硬切沿用普通邻域判断，按片段检查时目标片段的主轨无转场接口变化面积达到 10% 就计入硬切。返回 `motion.jumps`（片段内或转场中的单帧突变，含作品秒数、片段内秒数和变化面积）与 `motion.cuts`（无转场的硬切）；有突变时质量信号带 `motion_jump`。
  - 顶层 `region: [左, 上, 宽, 高]` 使用相对整帧的比例，左上角为原点，整个正面积选区须在画面内。例如 `{"rangeSec":[2,2.6],"sampleCount":6,"region":[0.25,0.3,0.5,0.4]}`。可配合指定时刻、片段或分镜。逐帧合成后先裁切原图再缩放或拼图，排版诊断仍针对整帧。时间码显示百分秒，以帧号为准。局部抽帧不能和 `compareWith`、`video: true` 或 `motionCheck: true` 混用。
  - 多处取图用 `batch`，例如 `{"batch":[{"rangeSec":[0,0.6],"sampleCount":6,"region":[0,0,0.5,1]},{"atSec":[1,1.1,1.2],"region":[0.5,0,0.5,1]}]}`。每次 2–4 组，每组选 `atSec` 或 `rangeSec`（可给 `sampleCount`，默认 5），各自可选 `region`。合计按请求数最多 16 帧，超出拒绝整批，避免均匀截断漏掉某组。顶层只搭配 `cardId` 或 `planId` 及 `aspectRatio`。同批共用投影、场景准备和离屏窗口，同组指定时刻落到同一帧只取一次，不跨组选区去重。
  - 批量回执 `mode: "batch"` 的 `frames` 按组顺序排列，`sheets` 的 `frameCount` 为各组实际帧数。交给模型时每组一个独立图片块，按 `sheets` 顺序对应 `region`、`frameIndices`、`timesSec` 及非空诊断。只支持文本时移除全部图片，保留定位信息与 `imageNotice`。同一批没有视频、体检、截图对照或写预览文件的副作用。
  - 局部拼图在本机复用裁切画面测量纹理移动，不多渲染一帧。按实际采样帧号递增，3–16 帧、首尾相隔至多 1 秒、相邻至多 0.15 秒才尝试。单组结果或批量的相应 `sheets[i]` 可带 `motionTrace`。上下半区各至多一条轨迹，`tracks[].atPct` 是参考帧纹理中心在选区内的横纵百分比。按实际帧序取下标 `floor(帧数 / 2)` 为参考，`dxPx`、`dyPx` 与本组帧逐项对应，表示各帧相对参考帧的画布像素位移（右下为正）。`stepPx` 是一次采样格距向上取整的像素数，不保证测量误差上限。8 帧及以上的长窗允许两端缺失，用 `null` 占位。必须连续跟到中心前后各两帧，且覆盖至少一半样本，失配后不跨遮挡续接。无图、解码异常、纹理不足或匹配不可靠时省略，不能据此认定画面静止。未识别物体、关节或相机运动，须看图复核。
  - 待审帧回执保留本次投影的 `cardId` 或 `planId`，每次取证需传同一个目标。`inspect_work` 的片段信息来自正式版本，待审只按预览画面判断。主导演与审片员都以发起对话校验自动接受的卡号，已自动接受则回到正式时间轴，不绕过待审和定稿锁。
  - 对范围内的手写 HTML 画面，另以 1080p 视口逐帧检查排版，复用待审投影和离屏测量，不生成额外截图。无此类片段时省略 `motion.layoutIssues`，检查通过时返回空数组。测量不可用时报告失败。
  - 每项包含 `kind`、`clipId`、`elementIds`、`message` 和作品时间 `fromSec`、`toSec`。同片段、同类型、同组节点的相邻帧合并，起止分别是首帧和末帧的时间，单帧两值相等。消息保留首次命中的片段内秒数。最多返回 20 段，超出时标记 `motion.layoutTruncated: true`，与 30 秒帧窗截断分开。具体规则见 [HTML 运行时](UI-REPLICA.md#逐帧排版检查)。
  - 单帧截图对照可传 `{ "atSec": [2.5], "compareWith": { "assetId": "screenshot", "region": [0.25, 0.1, 0.5, 0.8], "ignoreCamera": true } }`。只接受一个作品时刻，可配合 `cardId` 或 `planId`，与分镜、体检、视频小样分开调用。素材须为当前作品投影内可核验的图片。
  - `frames[0].image` 返回一张长边不超过 960 像素的对照图，左上为作品帧，右上为截图，下排各以 50% 叠加。`region` 可选，按画布比例填 `[x, y, 宽, 高]`，左上角为原点，宽高须为正且整个窗口在画布内。指定时把截图缩放至窗口大小，下排只裁这个窗口。省略时按整帧对照，截图等比居中留边。
  - `compareWith.ignoreCamera` 默认关闭。设为 `true` 时仅本次抽帧和排版检查忽略 HTML 场景返回的 `camera`，保留页面滚动和时间轴合成，不修改作品或导出设置。
- **`ask_user`** 仅用于选素材 `pick_files`、同意云端转写 `transcribe_consent`、真人录音 `record_voice`、关键方向选择 `form`，以及请用户点头 `confirm`。`confirm` 的 `purpose` 为 `start`（新片开工）或 `polish`（返工到上限后是否继续），任何权限档位都不跳过，用户谢绝时不触发新回合。新片在获准前，`write_scene` 与会合成配音的 `speak_narration` 会被宿主拦截。用户在请求卡之后用文字回复，或说过「直接做」「不用确认」，也算获准。请求卡完成后回执给导演。
- **`export_work`** 用 `kind: "preflight"` 预检。`video` 输出成片 MP4 或 `layer: "overlay"` 的透明 ProRes 4444 MOV，`subtitles` 输出 SRT/VTT，`cover` 按 `atSec` 生成 PNG 封面，`publish_text` 输出文案与按 `atSec` 标记的章节。只按用户要求生成文件。
  - 仅 MP4 视频支持 `compact: true` 小体积导出，默认关闭。顶层参数优先于 `preset.compact`。只调整视频压缩强度，分辨率、帧率和音轨设置保持不变。
  - 标准 MP4 的预检和导出共用字幕校验。`includeSubtitles: false` 仅在导出画幅和源帧范围内没有可见旁白字幕时作为无操作接受。按编码帧率、当前候选的主副文、画幅透明度和 `cutId` 对应的实际取帧窗口判断。透明包装层仍可单独选择是否包含字幕。
  - 视频（默认）提交后立即返回 `jobId`、`status` 和时间轴预计片长 `durationSec`。预检、编码和验片在作品队列内串行执行，其他 kind 保持同步。
  - 只读查询 `{"kind":"status","jobId":"…","waitSec":30}`，等待终态或到时返回，整数秒 0–30，默认 30。排队为 `queued`，运行中为 `running`，附 `progress`（0–1），有进度样本时估算剩余耗时 `estimatedRemainingSec`。进度到 1 仍须等终态。
  - `completed` 返回相对路径 `outputPath`、`preflight` 和可用的 `verification`（含实测片长和告警）、`overlay`。失败为 `failed` 并附 `message`，取消为 `cancelled`。查询只限当前作品运行期，保留在途任务和最近提交的 32 个终态。
- 视频导出的顶层可选参数 `motionBlur` 默认为 `true`，传 `false` 仅关闭本次导出的运动模糊，不写入作品。MP4、精华版、透明 ProRes 和 `preview_canvas` 的 `video: true` 小样共用自适应采样。首帧仅取中心。推进和滑入按半帧行程沿运动轴做高斯模糊（标准差上限 3 输出像素），甩镜和穿屏复用原有柔焦，含复刻指针时回退到时间采样。其他帧按相邻中心帧中越过一像素邻域的变化面积与对比度筛选，小幅循环跳过。时间采样从 180° 快门的 3、5 段中点逐级试采，间距过大时继续收窄曝光或截短外侧样本，最多合成 5 个位置，按预乘 alpha 在线性光空间平均。代码画面的 `frameIndex` 和 `localFrame` 保持整数，`timeSec` 和 `progress` 随采样时刻变化。字幕和界面复刻指针保留中心像素，抽帧、逐帧体检和工作台播放保持单次采样。

### 4. 内置导演专属联网查证（独立于剪辑工具）

仅在内置导演通道启用联网查证时注入，不暴露给外部本机智能体（外部智能体使用其自带联网能力）：

| 工具名       | 核心能力                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `web_search` | 经已启用的 DeepSeek 账号调用官方搜索接口检索公开资料，受全局限流保护并以不可信来源围栏返回                                                       |
| `web_fetch`  | 抓取指定公开网页并转为纯文本/Markdown（DeepSeek 官方抓取优先，未配 DeepSeek 时降级至经 DNS 预解析、IP 固定与逐跳重定向校验的 SSRF 硬化本机直抓） |
