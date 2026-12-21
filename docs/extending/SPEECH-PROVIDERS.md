# 接入语音合成（TTS）与语音识别（ASR）服务

Linetest 的语音能力采用两条清晰解耦的扩展链路：
- **配音合成（TTS）**：统一收口在主进程 `speechProfiles` 与声明式 `SPEECH_PROVIDERS` 注册表（当前内置 11 种云端、本地 MCP、离线模型与自定义 HTTP 驱动）。
- **语音识别（ASR）**：支持离线模型、标准本地 MCP 协议 [linetest-asr/1](../protocols/ASR-MCP-PROTOCOL.md) 与云端 OpenAI 兼容转写接口，统一服务于素材转写、口播精剪与“对导演说话”。

---

## 本机离线模型与账号密钥

在「设置 → 语音识别」或「设置 → 配音」选择本机模型。默认模型库在配置目录的 `models` 子目录下。确认许可后可下载 Apache-2.0 或 MIT 权重，暂停或退出保留断点，取消清理断点。SenseVoice 和 ZipVoice 需按上游许可自行获取后导入。导入只登记外部目录，移除登记不会删除原文件。更改目录时先复制并复检已下载模型，保存配置后切换，原库仍保留。

- `local_model` 识别在本机加载 Paraformer 或 SenseVoice，测试连接只加载模型。素材、口播和语音指令均不会回退到云端。
- 离线试听和旁白合成复用同一工作器。Kokoro 和 Matcha 支持预设音色，ZipVoice 需要授权的参考 WAV 和对应原文。已安装识别模型时会尝试本机词级对齐，对齐失败仍保留配音。Qwen3-TTS MLX 可下载和登记，推理需单独配置本地 MCP 服务。
- 选择「沿用」才会将指定内置导演账号的密钥保存到对应语音配置。云端识别切换服务地址时会撤销原录音授权。密钥只保存在主进程管理的本机配置里，不进入工作台快照或作品。

## 一、零代码接入外部配音或识别服务

在修改仓库代码前，优先确认能否直接通过现有通用协议接入：

1. **自定义 HTTP 配音**：在「设置 → 配音」选择 `custom_http` 驱动，支持 4 种响应解码（直出二进制 WAV/PCM、JSON base64、JSON hex、音频 URL），无需写代码。
2. **本地 MCP 配音**：在「设置 → 配音」选择 `mcp_speech` 驱动，主进程以长驻连接池复用你的本地 stdio MCP 服务。
3. **本地 MCP 语音识别**：实现 [linetest-asr/1](../protocols/ASR-MCP-PROTOCOL.md) 协议并在「设置 → 语音识别」配置启动命令（参考实现：`codexiaoke/linetest-asr-mcp`）。

---

## 二、向仓库贡献新的内置 TTS 驱动（`SPEECH_PROVIDERS`）

若需为某主流云厂商提供开箱即用的内置配音体验，只需按以下 4 步接入：

### 1. 在 `@linetest/contracts` 扩展驱动契约

在 `packages/contracts/src/media/` 中的语音配置 Schema 添加新的 `SpeechDriverKind` 枚举值及专属配置字段（保持向后兼容，新增字段须提供默认值或设为可选）。

### 2. 实现 `SpeechProvider` 接口

在 `apps/desktop/src/main/domains/speech/tts/providers/` 新增 `<provider-name>.ts`，实现 [types.ts](../../apps/desktop/src/main/domains/speech/tts/providers/types.ts) 中的 `SpeechProvider` 协议：

```ts
export interface SpeechProvider {
  readonly driver: SpeechDriverKind;
  readonly supportsTimestamps?: boolean;
  endpointOrigin(profile: SpeechProfile): string | undefined;
  isConfigured(profile: SpeechProfile): boolean;
  synthesize(
    req: SpeechProviderRequest,
    ctx: SpeechProviderContext,
  ): Promise<SpeechSynthesisResult>;
}
```

### 3. 在声明式注册表登记

在 `apps/desktop/src/main/domains/speech/tts/providers/index.ts` 将新驱动加入 `SPEECH_PROVIDERS`。由于 `SPEECH_PROVIDERS` 类型为 `Record<SpeechDriverKind, SpeechProvider>`，TypeScript 编译器会自动强制全覆盖，不会遗漏分支。

### 4. 必须遵守的 5 条安全与音频红线

1. **统一输出标准 44 字节头 16-bit PCM WAV**：直接使用 `providers/types.ts` 导出的 `pcm16ToWav` / `wavOrPcm`，阻断尾块夹带，确保三条混音链路（Web Audio / FFmpeg / WebCodecs）电平一致。Fish Audio 驱动仅在流式响应完整结束后，按实际字节数回填标准 PCM 头中成对出现的长度占位值（RIFF 为 `0xffffff24`，data 为 `0xffffff00`），再交由网关校验。
2. **严格遵守 `AbortSignal` 与超时**：把 `req.signal` 透传到 `ctx.fetchImpl`，单句取消或超时必须立即中止网络请求。
3. **错误信息严格归类脱敏**：只抛出 `new SpeechGatewayError(宿主中文提示, reason)`，**严禁**把服务商原始响应正文、请求 URL 或密钥拼进错误消息。
4. **凭据与端点绑定**：正确实现 `endpointOrigin(profile)`，确保用户切换服务站点或自定义地址时触发凭据重填校验。
5. **纯离线单测覆盖**：在 `apps/desktop/src/main/domains/speech/__tests__/` 中注入 `SpeechGatewayDependencies.fetch` 桩覆盖正常合成、HTTP 401/429/500 归类、取消与非法编码拒绝。
