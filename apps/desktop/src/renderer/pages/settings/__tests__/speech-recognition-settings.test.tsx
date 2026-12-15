import { isValidElement, type ComponentProps, type ReactElement } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DesktopRequestSchema,
  SpeechRecognitionSummarySchema,
  type SpeechRecognitionSummary,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { SettingsPage } from '../SettingsPage';
import { ASR_REFERENCE_REPO_URL, SpeechRecognitionSettings } from '../SpeechRecognitionSettings';

vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => vi.restoreAllMocks());

function renderRecognitionTab(recognition?: Partial<SpeechRecognitionSummary>) {
  const base = fixture('empty');
  const snapshot: WorkbenchSnapshot = recognition
    ? {
        ...base,
        speechRecognition: SpeechRecognitionSummarySchema.parse({
          ...base.speechRecognition,
          ...recognition,
        }),
      }
    : base;
  const send = vi.fn<Send>(async (request) => {
    expect(DesktopRequestSchema.parse(request)).toEqual(request);
    return true;
  });
  const buttons = vi.spyOn(ui, 'Button').mockClear();
  const factory = vi.mocked(jsxDEV).mockClear();
  const html = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/settings/recognition']}>
      <Routes>
        <Route
          path="/settings/:tab"
          element={<SettingsPage snapshot={snapshot} send={send} onBack={vi.fn()} />}
        />
      </Routes>
    </MemoryRouter>,
  );
  const renderedButtons = buttons.mock.calls.map(([props]) => props);
  const form = factory.mock.results
    .map(({ value }) => value)
    .find(
      (element): element is ReactElement<ComponentProps<'form'>> =>
        isValidElement<ComponentProps<'form'>>(element) && element.type === 'form',
    );
  return {
    html,
    send,
    async click(label: string) {
      const button = renderedButtons.find((props) =>
        renderToStaticMarkup(<>{props.children}</>).endsWith(label),
      );
      if (!button?.onClick || button.disabled) throw new Error('无法点击：' + label);
      await Reflect.apply(button.onClick, undefined, [{}]);
    },
    async submit() {
      if (!form?.props.onSubmit) throw new Error('缺少语音识别表单');
      await Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
    },
  };
}

describe('SpeechRecognitionSettings 语音识别设置页', () => {
  it('未配置时直达离线模型库，开发者服务收起且不提交空模型', async () => {
    const { html, submit, send } = renderRecognitionTab();
    for (const text of [
      '未配置',
      '本地离线识别（推荐）',
      '云端语音识别',
      'SenseVoiceSmall',
      'Paraformer-zh',
      '请先在上方获取或导入本地识别模型',
    ])
      expect(html).toContain(text);
    expect(html).toMatch(/aria-expanded="false"[^>]*>.*?高级 \/ 开发者本地 MCP 接入<\/button>/);
    expect(html).not.toMatch(/API Key|启动命令|OpenAI|config.json/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>保存<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>测试连接<\/button>/);
    await submit();
    expect(send).not.toHaveBeenCalled();
  });

  it('在同一条保存请求中提交云端选择与字段，旧凭据不回传', async () => {
    const { html, submit, send } = renderRecognitionTab({
      configured: true,
      openaiPluginConfigured: true,
    });
    for (const text of [
      '阿里百炼',
      '硅基流动',
      'Groq',
      'OpenAI',
      '自定义接口',
      '高级设置',
      '换了服务地址需要重新填写 Key。',
    ])
      expect(html).toContain(text);
    expect(html).toMatch(
      /高级设置<\/button><div[^>]+hidden=""[^>]*>.*?name="baseUrl".*?name="asrModel"/,
    );
    expect(html).not.toContain('SenseVoiceSmall');
    await submit();
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: 'save_speech_recognition',
      config: { driver: 'openai_plugin' },
      cloud: { baseUrl: '', asrModel: '', apiKey: '' },
    });
  });

  it('MCP 模式下展示完整字段与脱敏提示，提交保存发送合法 save_speech_recognition 请求', async () => {
    const { html, submit, click, send } = renderRecognitionTab({
      driver: 'mcp',
      configured: true,
      command: '/opt/venv/bin/python',
      args: 'server.py --token [已隐藏]',
      toolName: 'transcribe_audio',
      language: 'zh',
      hasSecret: true,
    });
    expect(html).toContain('已配置');
    expect(html).toMatch(/aria-expanded="true"[^>]*>.*?高级 \/ 开发者本地 MCP 接入<\/button>/);
    expect(ASR_REFERENCE_REPO_URL).toBe('https://github.com/codexiaoke/linetest-asr-mcp');
    await click('查看安装方法');
    expect(send).toHaveBeenCalledWith({ type: 'open_external_url', url: ASR_REFERENCE_REPO_URL });
    expect(html).toContain('查看安装方法');
    expect(html).not.toMatch(/API Key|SenseVoiceSmall|Paraformer/i);
    expect(html).toContain('/opt/venv/bin/python');
    expect(html).toContain('server.py --token [已隐藏]');
    expect(html).toContain('凭据已隐藏');

    await submit();
    expect(send).toHaveBeenCalledWith({
      type: 'save_speech_recognition',
      config: {
        driver: 'mcp',
        command: '/opt/venv/bin/python',
        args: 'server.py --token [已隐藏]',
        toolName: 'transcribe_audio',
        language: 'zh',
      },
    });

    await click('测试连接');
    expect(send).toHaveBeenLastCalledWith({ type: 'test_speech_recognition' });
  });

  it('连接测试的测试中、成功与失败状态准确展示，失败原因原样呈现', () => {
    const testingHtml = renderToStaticMarkup(
      <SpeechRecognitionSettings
        localModels={fixture('empty').localModels}
        recognition={SpeechRecognitionSummarySchema.parse({
          driver: 'mcp',
          configured: true,
          command: 'python',
          testState: { status: 'testing' },
        })}
        send={async () => true}
      />,
    );
    expect(testingHtml).toContain('测试中…');
    expect(testingHtml).toMatch(/<button[^>]*disabled[^>]*>测试中…<\/button>/);
    expect(testingHtml).toContain('首次启动可能需要加载模型，请稍候。');

    const okHtml = renderToStaticMarkup(
      <SpeechRecognitionSettings
        localModels={fixture('empty').localModels}
        recognition={SpeechRecognitionSummarySchema.parse({
          driver: 'mcp',
          configured: true,
          command: 'python',
          testState: {
            status: 'ok',
            checkedAt: '2026-12-11T00:00:00.000Z',
            message: '连接成功',
          },
        })}
        send={async () => true}
      />,
    );
    expect(okHtml).toContain('role="status"');
    expect(okHtml).toContain('连接成功');

    const failHtml = renderToStaticMarkup(
      <SpeechRecognitionSettings
        localModels={fixture('empty').localModels}
        recognition={SpeechRecognitionSummarySchema.parse({
          driver: 'mcp',
          configured: true,
          command: 'missing-bin',
          testState: {
            status: 'error',
            checkedAt: '2026-12-11T00:00:00.000Z',
            message: '无法启动本地识别服务',
          },
        })}
        send={async () => true}
      />,
    );
    expect(failHtml).toContain('role="alert"');
    expect(failHtml).toContain('无法启动本地识别服务');
  });
});

it('展示语音指令的服务与临时文件说明，并可独立撤销长期授权', async () => {
  const { html, send, click } = renderRecognitionTab({
    voiceCloud: { origin: 'https://voice.example.test', endpointId: 'a'.repeat(64), allowed: true },
  });
  expect(html).toContain('https://voice.example.test');
  expect(html).toContain(
    '按上面选的方式识别。录音不会存进作品，识别完立即删除。用云端识别时，发送前会先问你。',
  );
  await click('关闭长期授权');
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'revoke_voice_cloud_consent' });
});
