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
import {
  ASR_REFERENCE_REPO_URL,
  AsrReferenceCard,
  SpeechRecognitionSettings,
} from '../SpeechRecognitionSettings';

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
  it('未配置态如实显示未配置，推荐方案说明卡通过系统浏览器打开官方地址', async () => {
    expect(ASR_REFERENCE_REPO_URL).toBe('https://github.com/codexiaoke/linetest-asr-mcp');
    const { html, click, send } = renderRecognitionTab();
    for (const expected of [
      '语音识别',
      '未配置',
      '本地 MCP 服务',
      '沿用插件页的云端识别',
      '推荐方案',
      'linetest-asr-mcp',
      'sherpa-onnx',
      'Paraformer',
      '素材不出机器',
      '模型许可证',
      '连接测试',
      '保存',
    ]) {
      expect(html).toContain(expected);
    }
    await click('查看参考实现');
    expect(send).toHaveBeenCalledWith({ type: 'open_external_url', url: ASR_REFERENCE_REPO_URL });
    expect(html).not.toContain('config.json');
  });

  it('空仓库地址保留模型说明并隐藏外链按钮', () => {
    const html = renderToStaticMarkup(<AsrReferenceCard url="" send={async () => true} />);
    expect(html).toContain('模型许可证');
    expect(html).not.toContain('查看参考实现');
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

    await click('连接测试');
    expect(send).toHaveBeenLastCalledWith({ type: 'test_speech_recognition' });
  });

  it('连接测试的测试中、成功与失败状态准确展示，失败原因原样呈现', () => {
    const testingHtml = renderToStaticMarkup(
      <SpeechRecognitionSettings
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
        recognition={SpeechRecognitionSummarySchema.parse({
          driver: 'mcp',
          configured: true,
          command: 'python',
          testState: {
            status: 'ok',
            checkedAt: '2026-12-11T00:00:00.000Z',
            message: '连接成功，已检测到识别工具「transcribe_audio」',
          },
        })}
        send={async () => true}
      />,
    );
    expect(okHtml).toContain('role="status"');
    expect(okHtml).toContain('连接成功，已检测到识别工具「transcribe_audio」');

    const failHtml = renderToStaticMarkup(
      <SpeechRecognitionSettings
        recognition={SpeechRecognitionSummarySchema.parse({
          driver: 'mcp',
          configured: true,
          command: 'missing-bin',
          testState: {
            status: 'error',
            checkedAt: '2026-12-11T00:00:00.000Z',
            message: '无法启动本地 MCP 语音服务：spawn missing-bin ENOENT',
          },
        })}
        send={async () => true}
      />,
    );
    expect(failHtml).toContain('role="alert"');
    expect(failHtml).toContain('无法启动本地 MCP 语音服务：spawn missing-bin ENOENT');
  });
});

it('展示语音指令的服务与临时文件说明，并可独立撤销长期授权', async () => {
  const { html, send, click } = renderRecognitionTab({
    voiceCloud: { origin: 'https://voice.example.test', endpointId: 'a'.repeat(64), allowed: true },
  });
  expect(html).toContain('https://voice.example.test');
  expect(html).toContain('本地识别时录音会短暂写入系统临时目录，识别完立即删除');
  await click('关闭长期授权');
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'revoke_voice_cloud_consent' });
});
