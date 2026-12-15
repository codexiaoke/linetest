import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import {
  BuiltinProviderSummarySchema,
  DesktopRequestSchema,
  InstalledLocalModelSchema,
  LocalModelsSnapshotSchema,
  SpeechRecognitionSummarySchema,
  type LocalModelCapability,
  type LocalModelDownloadStatus,
  type PreflightComputeInfo,
} from '@linetest/contracts';
import { LOCAL_SPEECH_CATALOG, type Send } from '../../../shared/model';
import { LocalModelLibrarySection } from '../speech/local-models/LocalModelLibrarySection';
import { ProviderKeyReuseBar } from '../speech/ProviderKeyReuseBar';
import { CloudAsrPresetPicker } from '../speech/CloudAsrPresetPicker';
import { SpeechProfileForm } from '../SpeechProfileForm';
import { SpeechRecognitionSettings } from '../SpeechRecognitionSettings';

vi.mock('react/jsx-dev-runtime', { spy: true });
vi.mock('react', { spy: true });
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const send = vi.fn<Send>(async (request) => {
  expect(DesktopRequestSchema.parse(request)).toEqual(request);
  return true;
});
const compute: PreflightComputeInfo = {
  platform: 'darwin',
  arch: 'arm64',
  cpuModel: 'Apple M2',
  cpuCores: 8,
  memoryGb: 16,
  diskTargetPath: '/synthetic',
  recommendedTier: 'full',
  isAppleSilicon: true,
};
const modelId = 'asr-paraformer-zh';
const asr = InstalledLocalModelSchema.parse({
  id: modelId,
  name: 'Paraformer-zh',
  capability: 'asr',
  architecture: 'paraformer',
  source: 'downloaded',
  directoryName: 'asr',
  installedAt: '2026-12-01T00:00:00Z',
  sizeBytes: 165000000,
  verified: true,
});
const tts = InstalledLocalModelSchema.parse({
  ...asr,
  id: 'my-kokoro',
  name: '我的配音',
  architecture: 'kokoro',
  capability: 'tts',
  source: 'imported',
  speakers: [{ id: 'voice1', label: '小雨' }],
});

// 从实际渲染的按钮与表单调用事件，所有请求均经过公开契约校验。
function render(element: React.ReactElement) {
  const factory = vi.mocked(jsxDEV).mockClear();
  const html = renderToStaticMarkup(element);
  const nodes = factory.mock.results.map((item) => item.value);
  const buttons = nodes.filter(
    (node): node is React.ReactElement<React.ComponentProps<'button'>> =>
      React.isValidElement(node) && node.type === 'button',
  );
  const form = nodes.find(
    (node): node is React.ReactElement<React.ComponentProps<'form'>> =>
      React.isValidElement(node) && node.type === 'form',
  );
  return {
    html,
    async click(label: string) {
      const button = buttons.find((b) => renderToStaticMarkup(<>{b.props.children}</>) === label);
      if (!button?.props.onClick || button.props.disabled) throw Error('无法点击' + label);
      await Reflect.apply(button.props.onClick, undefined, []);
    },
    async submit(fields = new FormData()) {
      if (!form?.props.onSubmit) throw Error('没有表单');
      const data = vi.spyOn(globalThis, 'FormData').mockImplementation(function () {
        return fields;
      });
      try {
        await Reflect.apply(form.props.onSubmit, undefined, [
          { preventDefault: vi.fn(), currentTarget: { reset: vi.fn() } },
        ]);
      } finally {
        data.mockRestore();
      }
    },
  };
}

function library(
  capability: LocalModelCapability,
  options: {
    status?: LocalModelDownloadStatus;
    installed?: (typeof asr)[];
    hardware?: PreflightComputeInfo;
  } = {},
) {
  const downloads = options.status
    ? [
        {
          modelId,
          status: options.status,
          receivedBytes: 40000000,
          totalBytes: 100000000,
          speedBytesPerSec: 3000000,
          error: 'Error: /private/secret',
        },
      ]
    : [];
  const localModels = LocalModelsSnapshotSchema.parse({
    installed: options.installed ?? [],
    downloads,
    runtimeAvailable: true,
  });
  return render(
    <LocalModelLibrarySection
      capability={capability}
      localModels={localModels}
      preflightCompute={options.hardware ?? compute}
      send={send}
      disabled={false}
      onUse={vi.fn()}
    />,
  );
}

it('推荐项按用途分开，体检为 Apple Silicon 16 GB 时可推荐旗舰音色，低配设备提示要求', () => {
  const high = library('tts').html;
  expect(high.match(/推荐本机/g)).toHaveLength(5);
  expect(high).toContain('Qwen3-TTS Base');
  expect(high).not.toContain('SenseVoiceSmall');
  const low = library('tts', {
    hardware: {
      ...compute,
      memoryGb: 4,
      isAppleSilicon: false,
      recommendedTier: 'cloud_preferred',
    },
  }).html;
  expect(low).toContain('仅支持 Apple Silicon');
  expect(low).toContain('建议 16 GB+ 内存');
  expect(low).toContain('建议 8 GB+ 内存');
  const recognition = library('asr').html;
  expect(recognition).toContain('SenseVoiceSmall');
  expect(recognition).toContain('Paraformer-zh');
  expect(recognition).not.toContain('Kokoro');
  expect(library('asr', { hardware: { ...compute, diskFreeBytes: 1 } }).html).toContain(
    '空间偏紧，推荐云端',
  );
});

it('获取只打开许可窗口，明确同意后才请求下载', async () => {
  const open = vi.fn();
  vi.mocked(React.useState)
    .mockReturnValueOnce([false, vi.fn()])
    .mockReturnValueOnce([false, open]);
  await library('asr').click('获取模型');
  expect(open).toHaveBeenCalledWith(true);
  expect(send).not.toHaveBeenCalled();
  vi.mocked(React.useState).mockReturnValueOnce([false, vi.fn()]).mockReturnValueOnce([true, open]);
  const dialog = library('asr');
  expect(dialog.html).toContain('确认模型使用协议');
  expect(dialog.html).toContain('234.7 MB');
  expect(dialog.html).toContain('Apache-2.0');
  await dialog.click('同意协议并下载');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'download_local_model',
    modelId,
    acceptedLicense: true,
  });
});

it.each([
  ['asr', 'SenseVoiceSmall', 'FunASR 模型许可'],
  ['tts', 'ZipVoice-Distill', 'CC BY-NC'],
] as const)('%s 受限权重只提供上游和手动导入', async (capability, name, license) => {
  const { html, click } = library(capability);
  const card = html.split('aria-label="' + name + '"')[1]?.split('</article>')[0];
  expect(card).toContain(license);
  expect(card).toContain('查看上游仓库');
  expect(card).toContain('需从上游自行获取后导入本地目录');
  expect(card).not.toContain('获取模型');
  await click('导入本地目录…');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'import_local_model_directory',
    capability,
  });
});

it('官网、导入和迁移只派发指定意图', async () => {
  const { click } = library('tts');
  await click('查看上游仓库');
  expect(send).toHaveBeenCalledWith({
    type: 'open_external_url',
    url: LOCAL_SPEECH_CATALOG.find((m) => m.capability === 'tts')?.upstreamRepoUrl,
  });
  await click('导入本地模型目录…');
  expect(send).toHaveBeenCalledWith({ type: 'import_local_model_directory', capability: 'tts' });
  await click('更改目录…');
  expect(send).toHaveBeenCalledWith({ type: 'choose_models_directory', migrateExisting: true });
});

it.each(['queued', 'downloading', 'verifying', 'extracting'] as const)(
  '展示 %s 真实进度、速率、暂停和取消',
  async (status) => {
    const { html, click } = library('asr', { status });
    expect(html).toContain('aria-valuenow="40"');
    expect(html).toContain('40 MB / 100 MB');
    expect(html).toContain('3 MB/s');
    await click('暂停');
    await click('取消');
    expect(send).toHaveBeenCalledWith({ type: 'pause_local_model_download', modelId });
    expect(send).toHaveBeenCalledWith({ type: 'cancel_local_model_download', modelId });
  },
);

it.each([
  ['paused', '继续下载', '已保留 40 MB'],
  ['failed', '重试下载', '下载失败'],
] as const)('%s 可继续原任务，不泄露错误细节', async (status, action, feedback) => {
  const { html, click } = library('asr', { status });
  expect(html).toContain(feedback);
  expect(html).not.toContain('/private/secret');
  await click(action);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'download_local_model',
    modelId,
    acceptedLicense: true,
  });
});

it('导入目录独立列出，二次确认只移除登记', async () => {
  const open = vi.fn();
  vi.mocked(React.useState).mockReturnValueOnce([false, open]);
  await library('tts', { installed: [tts] }).click('移除');
  expect(open).toHaveBeenCalledWith(true);
  expect(send).not.toHaveBeenCalled();
  vi.mocked(React.useState).mockReturnValueOnce([true, open]);
  const { html, click } = library('tts', { installed: [tts] });
  expect(html).toContain('本地导入');
  expect(html).toContain('仅移除登记，不删原文件');
  await click('确认移除');
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'delete_local_model', modelId: tts.id });
});

it.each(['asr', 'tts'] as const)('只沿用 %s 兼容且已启用的账号，不渲染密钥', async (target) => {
  const accounts = [
    'openai',
    'groq',
    'minimax',
    'deepseek',
    'dashscope',
    'doubao',
    'openai_compatible',
  ].map((provider) => ({
    ...BuiltinProviderSummarySchema.parse({
      provider,
      id: provider,
      name: provider,
      apiKeyConfigured: provider !== 'dashscope',
      enabled: provider !== 'doubao',
      ...(provider === 'openai_compatible' && { baseUrl: 'https://api.openai.com.example.test' }),
    }),
    apiKey: 'synthetic-secret',
  }));
  const { html, click } = render(
    <ProviderKeyReuseBar providers={accounts} target={target} disabled={false} send={send} />,
  );
  expect(html).toContain(target === 'tts' ? 'MiniMax' : 'Groq');
  expect(html).not.toContain(target === 'tts' ? 'Groq' : 'MiniMax');
  expect(html).not.toMatch(/synthetic-secret|豆包|阿里百炼|deepseek/);
  expect(html.match(/一键沿用/g)).toHaveLength(2);
  await click('一键沿用 OpenAI Key');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'reuse_provider_key_for_speech',
    providerAccountId: 'openai',
    target,
  });
});

it('云端预设同时更换地址和模型，清除上个厂商的输入', async () => {
  const onChange = vi.fn();
  const { html, click } = render(
    <CloudAsrPresetPicker
      value={{ apiKey: 'typed', asrModel: 'whisper-1', baseUrl: '' }}
      onChange={onChange}
      disabled={false}
      providers={[]}
      send={send}
      hasSecret={false}
      onReused={vi.fn()}
    />,
  );
  expect(html).toMatch(/高级设置<\/button><div[^>]+hidden=""[^>]*>.*?name="baseUrl"/);
  await click('Groq');
  expect(onChange).toHaveBeenCalledWith({
    apiKey: '',
    baseUrl: 'https://api.groq.com/openai/v1',
    asrModel: 'whisper-large-v3-turbo',
  });
  await click('自定义接口');
  expect(onChange).toHaveBeenLastCalledWith({
    apiKey: '',
    baseUrl: '',
    asrModel: '',
    custom: true,
  });
});

it('本地配音以所选模型和预设音色保存，不接受空模型', async () => {
  const empty = render(
    <SpeechProfileForm initialDriver="local_model" send={send} close={vi.fn()} />,
  );
  expect(empty.html).toContain('请先在上方获取或导入本地配音模型');
  expect(empty.html).toMatch(/<button[^>]*disabled[^>]*>保存<\/button>/);
  await empty.submit();
  expect(send).not.toHaveBeenCalled();
  const { html, submit } = render(
    <SpeechProfileForm initialDriver="local_model" models={[tts]} send={send} close={vi.fn()} />,
  );
  expect(html).toContain('小雨');
  expect(html).toContain('name="localModelId" value="my-kokoro"');
  const fields = new FormData();
  fields.set('localModelId', tts.id);
  fields.set('voice', 'voice1');
  fields.set('name', tts.name);
  await submit(fields);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'save_speech_profile',
      profile: expect.objectContaining({
        driver: 'local_model',
        localModelId: tts.id,
        voice: 'voice1',
        speed: 1,
      }),
    }),
  );
});

it('离线识别只保存已校验的识别模型和语言，缺运行库时保存与测试均禁用', async () => {
  const page = (runtimeAvailable: boolean) =>
    render(
      <SpeechRecognitionSettings
        send={send}
        recognition={SpeechRecognitionSummarySchema.parse({
          driver: 'local_model',
          configured: true,
          localModelId: modelId,
          language: 'zh',
        })}
        localModels={LocalModelsSnapshotSchema.parse({ installed: [tts, asr], runtimeAvailable })}
      />,
    );
  const unavailable = page(false);
  await unavailable.submit();
  expect(unavailable.html).toContain('未检测到本地离线语音运行库');
  expect(unavailable.html).toMatch(/<button[^>]*disabled[^>]*>测试连接<\/button>/);
  expect(send).not.toHaveBeenCalled();
  const { submit, click, html } = page(true);
  expect(html).not.toContain('我的配音');
  await submit();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'save_speech_recognition',
    config: { driver: 'local_model', modelId, language: 'zh' },
  });
  await click('测试连接');
  expect(send).toHaveBeenLastCalledWith({ type: 'test_speech_recognition' });
});

it('从模型卡快捷启用识别只保存目标模型和语言，不自动发起识别', async () => {
  const { click } = render(
    <SpeechRecognitionSettings
      send={send}
      recognition={SpeechRecognitionSummarySchema.parse({
        driver: 'openai_plugin',
        configured: false,
      })}
      localModels={LocalModelsSnapshotSchema.parse({ installed: [asr], runtimeAvailable: true })}
    />,
  );
  await click('设为当前使用');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'save_speech_recognition',
    config: { driver: 'local_model', modelId, language: 'auto' },
  });
});

it('ZipVoice 同时提交参考 WAV 和原文，不允许只改其中一项', async () => {
  const clone = { ...tts, architecture: 'zipvoice' as const, supportsCloning: true, speakers: [] };
  const page = render(
    <SpeechProfileForm initialDriver="local_model" models={[clone]} send={send} close={vi.fn()} />,
  );
  expect(page.html).toContain('已授权的参考 WAV 路径');
  const form = new FormData();
  form.set('name', '本人声音');
  form.set('localModelId', clone.id);
  form.set('refAudioPath', '/synthetic/reference.wav');
  await page.submit(form);
  expect(send).not.toHaveBeenCalled();
  form.set('refText', '本人录音');
  await page.submit(form);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      profile: expect.objectContaining({
        extra: { refAudioPath: '/synthetic/reference.wav', refText: '本人录音' },
      }),
    }),
  );
});
