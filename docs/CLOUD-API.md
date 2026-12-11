# Linetest 云服务接口协议（linetest-cloud/1）

> **状态：草案，暂缓、未排期。** 2026-12-11 决定内置导演先只支持用户自带模型 Key，本协议描述的中转、账号与积分暂不实施；重新启动前需重新确认定价原则与合规前提。

本文件定义 Linetest 桌面端与 Linetest 云服务（独立仓库 `linetest-cloud`）之间的接口：账号登录、设备会话、积分与模型中转。它是两端各自实现、各自测试的唯一约定；产品背景见 [产品文档](PRODUCT-SPEC.md) FR-18，客户端架构见 [技术架构](ARCHITECTURE.md) 第 8.4 节。

## 0. 适用范围与总原则

- **只服务内置导演**：云服务提供的模型能力只给 Linetest 桌面端的内置导演使用，不是通用模型 API。服务端不向用户签发可在别处使用的 API Key；访问令牌短时有效、绑定设备、只能调用本协议列出的模型别名，并受限流与单次上限约束。
- **自带通道不经过云服务**：本机编程智能体（ACP）与用户自备 API Key 的调用不经过云服务、不扣积分，云服务也看不到它们。
- **素材不上传**：桌面端只把导演对话所需的内容（文字、导演主动查看的抽帧截图）发给中转；原始素材文件、作品目录、配置文件从不上传。
- **正文不落盘**：服务端默认不持久化请求与回复正文，只记录计费与排障需要的元数据（时间、模型别名、上游模型、token 数、积分、耗时、结果码）。如后续因合规需要留存正文，必须先改本文件与产品文档并在界面告知。
- **金额一律整数积分**：积分是不可分割的整数单位；任何计算先在服务端按定价表算出整数再入账，向上取整。
- **当前阶段不接真实支付**：没有经营主体之前，积分只能由系统赠送或管理员发放；充值接口保留路由但返回 `501`。

## 1. 传输与通用约定

- 基础地址：`https://<cloud-host>/v1`。桌面端读取 `LINETEST_CLOUD_URL` 覆盖（开发环境如 `http://127.0.0.1:8787/v1`）；生产地址待定，作为常量集中定义。生产环境只允许 HTTPS。
- 请求与响应正文为 UTF-8 JSON（中转流式响应为 SSE）。时间一律 ISO 8601 UTC 字符串。
- 桌面端每个请求携带：
  - `X-Linetest-Client: desktop/<appVersion> (<platform>-<arch>)`
  - `X-Linetest-Device: <deviceId>`（首次登录时由桌面端生成的随机 UUID，存于本机账号文件）
  - 已登录请求另带 `Authorization: Bearer <accessToken>`
- 有副作用的请求（发码、登录、中转）可带 `Idempotency-Key: <uuid>`；服务端在 24 小时内对同一用户 + 同一键返回首次结果，不重复执行、不重复扣费。
- 错误统一为非 2xx 状态码加：

```json
{ "error": { "code": "insufficient_credits", "message": "积分不足，本次需要约 120 积分，当前余额 80", "details": {} } }
```

`message` 为可直接展示给用户的中文，不含令牌、内部地址或上游厂商的原始报错正文。

| `code` | HTTP | 含义 |
|---|---|---|
| `invalid_request` | 400 | 参数校验失败，`details.issues` 给出字段 |
| `unauthorized` | 401 | 无令牌、令牌过期或已吊销；桌面端先刷新一次，仍失败则回到未登录态 |
| `insufficient_credits` | 402 | 余额不足以预扣本次请求 |
| `forbidden` | 403 | 账号被停用，或设备已被移除 |
| `not_found` | 404 | 资源不存在 |
| `conflict` | 409 | 幂等键冲突（同键不同请求体） |
| `request_too_large` | 413 | 超过单次输入上限（见 4.3） |
| `rate_limited` | 429 | 触发限流，响应头 `Retry-After`（秒） |
| `not_implemented` | 501 | 当前阶段未开放（如充值） |
| `upstream_error` | 502 | 上游模型服务出错，已按 5.3 退还预扣 |
| `upstream_timeout` | 504 | 上游超时，已按 5.3 处理 |
| `internal` | 500 | 其他服务端错误 |

## 2. 账号与登录

### 2.1 身份与实名

- 一个用户以**中国大陆手机号**为唯一身份（`+86` 11 位），作为实名依据。不支持邮箱或第三方登录。
- 验证码经 `SmsSender` 接口发出。实现：`console`（开发与内测：服务端只把验证码写进标准错误日志，供管理员通过命令行工具查询后转告测试用户）与 `aliyun`（正式短信，取得经营主体与短信签名后启用）。两种实现对客户端完全一致。
- 内测阶段由管理员维护手机号白名单；不在白名单的号码发码返回 `403 forbidden`，文案“目前为邀请内测”。

### 2.2 接口

**`POST /auth/sms/send`**：`{ "phone": "13800138000" }` → `204`。
- 6 位数字验证码，5 分钟有效，验证失败 5 次作废。
- 限流：同一手机号 60 秒 1 次、24 小时 10 次；同一 IP 24 小时 30 次。触发时 `429`。

**`POST /auth/sms/verify`**：

```json
{ "phone": "13800138000", "code": "123456",
  "device": { "id": "<uuid>", "name": "小柯的 MacBook Pro", "platform": "darwin-arm64", "appVersion": "0.2.0" } }
```

→ `200`

```json
{ "accessToken": "<jwt>", "accessTokenExpiresAt": "2026-12-11T08:15:00Z",
  "refreshToken": "<opaque>", "refreshTokenExpiresAt": "2027-03-11T08:00:00Z",
  "user": { "id": "usr_…", "phoneMasked": "138****8000", "createdAt": "…", "isNew": true } }
```

- 新用户在此刻自动建档，并发放新用户赠送积分（见 5.1）。
- 访问令牌：JWT（服务端密钥签名），有效期 15 分钟，载荷只含用户 ID、设备 ID、会话 ID。
- 刷新令牌：不透明随机串（服务端只存哈希），有效期 90 天，**每次刷新轮换**。

**`POST /auth/refresh`**：`{ "refreshToken": "…" }` → 同上结构的新令牌对。已轮换掉的旧刷新令牌再次出现时，视为泄露，吊销该设备会话整条链并返回 `401`。

**`POST /auth/logout`**（已登录）：吊销当前设备会话 → `204`。

**`GET /me`**（已登录）→

```json
{ "user": { "id": "usr_…", "phoneMasked": "138****8000", "createdAt": "…" },
  "credits": { "balance": 4520, "expiringSoon": [ { "amount": 500, "expiresAt": "…" } ] } }
```

**`GET /devices`** / **`DELETE /devices/{deviceId}`**（已登录）：列出、移除本账号的设备会话；移除即吊销该设备的刷新令牌。

## 3. 模型目录

**`GET /relay/models`**（已登录）→

```json
{ "models": [
  { "id": "linetest-director", "label": "导演（标准）", "supportsImages": true, "contextTokens": 128000, "maxOutputTokens": 16000,
    "pricing": { "inputPer1k": 2, "cachedInputPer1k": 1, "outputPer1k": 8 }, "default": true },
  { "id": "linetest-director-fast", "label": "导演（快速）", "supportsImages": false, "contextTokens": 64000, "maxOutputTokens": 8000,
    "pricing": { "inputPer1k": 1, "cachedInputPer1k": 1, "outputPer1k": 2 } }
] }
```

- `id` 是 Linetest 自己的模型别名，客户端只认别名；别名到上游厂商与具体模型的映射只存在服务端配置里，可随时调整而不改客户端。
- `pricing` 单位为“积分 / 1000 token”，整数。别名、标签与价格均为示例，以服务端配置为准。
- 第一批只接国内模型厂商（如 DeepSeek、通义千问、Kimi、智谱）；需要看图的别名映射到支持图像输入的模型。

## 4. 模型中转

### 4.1 请求

**`POST /relay/chat/completions`**（已登录），请求体为 OpenAI Chat Completions 兼容子集：

- 支持字段：`model`（必须是 3 节列出的别名）、`messages`（`system` / `user` / `assistant` / `tool`；`user` 内容可含 `text` 与 `image_url`（仅 `data:` URL，单张不超过 5 MB））、`tools`、`tool_choice`、`stream`、`stream_options.include_usage`、`max_tokens` / `max_completion_tokens`、`temperature`、`top_p`、`reasoning_effort`、`response_format`。
- 未列出的字段被丢弃，不透传上游。`model` 不在目录内返回 `400 invalid_request`；图片发给不支持图像的别名同样返回 `400`。
- 服务端在转发前把别名替换为上游模型，并按上游要求改写字段；向上游请求时开启 usage 统计。

### 4.2 响应

- 非流式：OpenAI 兼容的 `chat.completion` 对象，`model` 字段为别名，额外附加 `linetest` 对象。
- 流式（`stream: true`）：SSE，`chat.completion.chunk` 序列，最后一个数据块必须带 `usage`，并附加 `linetest` 对象，然后 `data: [DONE]`。
- `linetest` 对象：`{ "requestId": "req_…", "charged": 37, "balance": 4483 }`，桌面端据此刷新余额显示。
- 每个响应带 `X-Linetest-Request-Id`，用户反馈问题时据此排查。

### 4.3 限制

- 单用户并发中转请求不超过 3 个；每分钟不超过 60 个请求。
- 单次输入估算不超过所选别名的 `contextTokens`，`max_tokens` 不超过 `maxOutputTokens`（缺省取 `maxOutputTokens`）。
- 上游首个字节超时 60 秒，整次请求超时 10 分钟。

## 5. 积分

### 5.1 账本

- 积分只记在追加式流水表里，余额等于流水合计；任何修改都以新增一条流水完成，不改不删历史。
- 流水类型：`grant`（赠送，可带到期时间）、`purchase`（充值，当前阶段不用）、`hold`（预扣）、`settle`（结算）、`release`（退还预扣）、`refund`（退款）、`adjust`（管理员调整，必须写原因）、`expire`（到期作废）。
- 新用户赠送额度、赠送积分有效期、内测白名单均为服务端配置，由管理员命令行工具维护。
- 扣减顺序：先扣最早到期的赠送积分，再扣不过期的积分。

### 5.2 一次中转请求的计费

1. **预扣**：按输入 token 估算与 `max_tokens` 计算本次上限费用，在一个数据库事务里检查余额并写入 `hold`；余额不足返回 `402 insufficient_credits`，不调用上游。
2. **结算**：上游返回 `usage` 后按定价表计算实际费用（向上取整到整数积分，最低 1 积分），在一个事务里写入 `settle`（实际费用）并释放预扣差额。
3. 每次请求的 `hold` / `settle` / `release` 以请求 ID 关联，可完整追溯。

### 5.3 异常

- 上游在产出任何内容前失败或超时：全额 `release`，返回 `502` / `504`。
- 流式过程中客户端断开或上游中断：按上游返回的 `usage` 结算；拿不到 `usage` 时按已转发内容的 token 计数估算结算，其余 `release`。
- 服务端崩溃遗留的 `hold`：后台任务在 15 分钟后自动 `release`。
- 同一 `Idempotency-Key` 的重试不产生第二次预扣。

### 5.4 充值（预留）

`POST /billing/orders`、`GET /billing/orders/{id}` 路由保留，当前返回 `501 not_implemented`。接入微信支付或支付宝需要经营主体，届时另行修订本节。

## 6. 版本与兼容

- 路径前缀 `/v1` 为协议主版本；新增可选字段与新接口不升主版本，删除或改变字段语义必须升版本。
- 客户端忽略响应里的未知字段。账号与积分接口的请求里出现未知字段时，服务端返回 `400 invalid_request`；中转请求按 4.1 丢弃未知字段。
- `GET /meta`（无需登录）返回 `{ "minClientVersion": "0.2.0", "notice": null }`，低于最低版本的客户端在登录与中转前提示升级。
