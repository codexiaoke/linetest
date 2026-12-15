# 接入语音合成（TTS）与语音识别（ASR）服务

Linetest 的语音能力采用两条清晰解耦的扩展链路：
- **配音合成（TTS）**：统一收口在主进程 `speechProfiles` 与声明式 `SPEECH_PROVIDERS` 注册表（当前内置 11 种云端、本地 MCP、系统 `say` 与自定义 HTTP 驱动）。
- **语音识别（ASR）**：支持标准本地 MCP 协议 [linetest-asr/1](../protocols/ASR-MCP-PROTOCOL.md) 与云端 OpenAI 兼容转写接口，统一服务于素材转写、口播精剪与“对导演说话”。

---

## 一、零代码接入外部配音或识别服务

在修改仓库代码前，优先确认能否直接通过现有通用协议接入：

1. **自定义 HTTP 配音**：在「设置 → 配音」选择 `custom_http` 驱动，支持 4 种响应解码（直出二进制 WAV/PCM、JSON base64、JSON hex、音频 URL），无需写代码。
2. **本地 MCP 配音**：在「设置 → 配音」选择 `mcp_speech` 驱动，主进程以长驻连接池复用你的本地 stdio MCP 服务。
3. **本地 MCP 语音识别（推荐）**：实现 [linetest-asr/1](../protocols/ASR-MCP-PROTOCOL.md) 协议并在「设置 → 语音识别」配置启动命令（参考实现：`codexiaoke/linetest-asr-mcp`）。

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

1. **统一输出标准 44 字节头 16-bit PCM WAV**：直接使用 `providers/types.ts` 导出的 `pcm16ToWav` / `wavOrPcm`，阻断尾块夹带，确保三条混音链路（Web Audio / FFmpeg / WebCodecs）电平一致。
2. **严格遵守 `AbortSignal` 与超时**：把 `req.signal` 透传到 `ctx.fetchImpl`，单句取消或超时必须立即中止网络请求。
3. **错误信息严格归类脱敏**：只抛出 `new SpeechGatewayError(宿主中文提示, reason)`，**严禁**把服务商原始响应正文、请求 URL 或密钥拼进错误消息。
4. **凭据与端点绑定**：正确实现 `endpointOrigin(profile)`，确保用户切换服务站点或自定义地址时触发凭据重填校验。
5. **纯离线单测覆盖**：在 `apps/desktop/src/main/domains/speech/__tests__/` 中注入 `SpeechGatewayDependencies.fetch` 桩覆盖正常合成、HTTP 401/429/500 归类、取消与非法编码拒绝。
