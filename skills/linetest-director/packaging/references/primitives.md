# 视觉原语：按需求选用

用 `propose_scene`（`kind: primitive`）新增候选，`scene` 为 `{ kind: 'primitive_scene', objects: [...], actions: [...] }`，`actions` 必写，无动作写空数组。每个对象有场景内唯一的 `id`，可选 `label`、`morphId`（供相邻片段 `semantic_morph` 对应）。字段枚举与长度以工具 Schema 报错为准。

## 按视觉需求选原语

| 需求                     | 原语            | 核心要点                                                                                             |
| ------------------------ | --------------- | ---------------------------------------------------------------------------------------------------- |
| 逐步展示代码             | `code_stepper`  | `language` 加 `steps`（每步是完整代码），每步不超过 10 行、单行不超 58 字符；配 `step`               |
| 命令行与结果             | `terminal_box`  | `lines` 3–7 行；配 `step`、`highlight` 突出关键指标                                                  |
| 架构、请求链路、关系     | `diagram_graph` | `nodes` 3–6 个、标签不超 10 字；`edges` 的 `from`、`to` 必须存在于 `nodes`                           |
| 队列、流水线             | `queue_track`   | `items` 加 `enqueue`、`highlight`                                                                    |
| 少量指标对比表           | `matrix_grid`   | `cells` 二维数组，最多约 4 列 5 行，单元格短                                                         |
| 重点结论                 | `callout_card`  | `title` 加 `body`，放叠加轨或单幕结尾                                                                |
| 公式                     | `math_formula`  | `latex`；讲推演优先用原理模板                                                                        |
| 数据图                   | `data_chart`    | `chartType`：`bar`、`line`、`scatter`、`waffle`；`items` 带 `label`、`value`；讲到差异时用 `compare` |
| 引语                     | `quote_card`    | `source`、`quote`，引文须与原话一致                                                                  |
| 多列对照                 | `compare_table` | `columns` 至少两列；`highlightColumn` 指向重点列                                                     |
| 关键数字与里程碑         | `metric_hud`    | `layout`：`counter`、`kpi_row`、`timeline`；数字变化配 `count`                                       |
| 画中画、浏览器框、设备卡 | `pip_frame`     | `style`：`circle`、`rounded`、`browser_window`、`device_card`                                        |
| 讲解角色                 | `mascot_badge`  | `mood` 随讲解切换，配 `step`                                                                         |
| 故事卡、多栏看板         | `kanban_board`  | `layout`：`story_card`、`columns`；配 `fill`、`step`                                                 |

## 扩展插件组件（`pack_widget`）

如需使用已安装第三方场景包提供的扩展对象，可按插件声明填写 `{ id, kind: 'pack_widget', packId, widgetId, params }`（常规创作优先选用 `templates.md` 中的 33 套活跃画件与上表 14 类标准原语）。

## 八类语义动作

格式 `{ id, targetId, kind, timing, durationTicks, params }`，`targetId` 必须是同场景对象的 `id`。`timing` 用片段内刻度 `{ atTick }`，或用 `{ anchor: { targetClipId, cueId, offsetTicks } }` 挂靠词；改配音后核对锚点是否仍可解析。

| `kind`      | 用途                       |
| ----------- | -------------------------- |
| `step`      | 递进代码、终端、情绪等状态 |
| `highlight` | 高亮节点或对象             |
| `connect`   | 请求经过时点亮连线         |
| `enqueue`   | 请求依次入队               |
| `fill`      | 逐步填充矩阵或看板         |
| `compare`   | 同一画面揭开数据对比       |
| `count`     | 指标从起始值滚到结果       |
| `decompose` | 把公式拆成可逐步读懂的部分 |
