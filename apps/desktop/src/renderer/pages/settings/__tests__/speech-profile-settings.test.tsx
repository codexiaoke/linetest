import { expect, it, vi } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import {
  SpeechDriverKindSchema,
  SpeechProfileSummarySchema,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { fixture } from '../../../shared/testing';
import { AudioPreviewBridge, AudioPreviewBridgeContext } from '../../../shared/state';
import { SettingsPage } from '../SettingsPage';
import { SpeechProfileForm } from '../SpeechProfileForm';
import {
  DEVELOPER_DRIVERS,
  RECOMMENDED_DRIVERS,
  SPEECH_DRIVERS,
  readSpeechProfile,
} from '../speech-profile-fields';
import { useSpeechProfilePreview } from '../useSpeechProfilePreview';

vi.mock('react', { spy: true });

const profiles = SpeechProfileSummarySchema.array().parse([
  {
    id: 'voice',
    driver: 'elevenlabs_tts',
    name: '中文讲解',
    voice: 'public-voice',
    model: 'public-model',
    enabled: true,
    configured: true,
    hasSecret: true,
    supportsTimestamps: true,
  },
]);

const send = async () => true;
const close = () => {};

function renderSettings(snapshot: WorkbenchSnapshot) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/settings/speech']}>
      <Routes>
        <Route
          path="/settings/:tab"
          element={<SettingsPage snapshot={snapshot} send={send} onBack={close} />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

it('空态配音页提供一键启用系统免费朗读与配置云端配音入口，不暴露底层文件名', () => {
  const html = renderSettings(fixture('empty'));
  for (const expected of ['配音', '还没有配置配音', '一键启用系统免费朗读', '配置云端配音'])
    expect(html).toContain(expected);
  expect(html).not.toContain('config.json');
});

it('配音弹窗以卡片覆盖全部 11 项服务并提供推荐音色点选', () => {
  const allDrivers = [...RECOMMENDED_DRIVERS, ...DEVELOPER_DRIVERS];
  expect(new Set(allDrivers)).toEqual(new Set(SpeechDriverKindSchema.options));
  const html = renderToStaticMarkup(<SpeechProfileForm send={send} close={close} />);
  for (const id of SpeechDriverKindSchema.options) {
    expect(html).toContain(SPEECH_DRIVERS[id].label);
  }
  expect(html).toContain('推荐音色');
  expect(html).toContain('Tingting');
  expect(html).toContain('role="slider"');
  expect(html).not.toContain('type="password"');
});

it('已有配置只展示公开摘要，密码框留空且可选参数收入折叠区', () => {
  const profile = profiles[0];
  if (!profile) throw Error('缺少语音配置夹具');
  const enriched = {
    ...profile,
    apiKey: 'synthetic-key',
    accessToken: 'synthetic-token',
    headers: { Authorization: 'synthetic-header' },
  };
  const html = renderSettings({
    ...fixture('empty'),
    speechProfiles: [enriched],
    activeSpeechProfileId: profile.id,
  });
  for (const expected of ['当前默认：中文讲解', 'public-voice', '默认', 'ElevenLabs', '添加配音'])
    expect(html).toContain(expected);
  expect(html).toMatch(/<button(?=[^>]*\bdisabled="")[^>]*>试听<\/button>/);
  expect(html).not.toContain('synthetic-');
  const form = renderToStaticMarkup(
    <SpeechProfileForm profile={enriched} send={send} close={close} />,
  );
  expect(form).toContain('更多参数（可选）');
  expect(form).toContain('public-model');
  expect(form).toContain('已保存，留空沿用');
  expect(form).toMatch(/<input(?=[^>]*name="apiKey")(?=[^>]*type="password")(?![^>]*value=)[^>]*>/);
  expect(form).not.toContain('synthetic-');
});

it('已有配置留空沿用密钥，填写新凭据时才提交，并过滤其他驱动字段', () => {
  const profile = profiles[0];
  if (!profile) throw Error('缺少语音配置夹具');
  const form = new FormData();
  form.set('name', '中文说明');
  form.set('apiKey', ' ');
  form.set('accessToken', '无关字段');
  const retained = readSpeechProfile(form, profile.driver, 'binary_wav', true, profile);
  expect(retained.preserveSecret).toBe(true);
  expect(retained.profile.apiKey).toBeUndefined();
  expect(retained.profile.accessToken).toBeUndefined();
  form.set('apiKey', 'synthetic-replacement');
  const replaced = readSpeechProfile(form, profile.driver, 'binary_wav', true, profile);
  expect(replaced.preserveSecret).toBe(true);
  expect(replaced.profile.apiKey).toBe('synthetic-replacement');
});

it('编辑自定义请求时逐项提交请求头，保留空值删除指令和其余配置', () => {
  const profile = SpeechProfileSummarySchema.parse({ ...profiles[0], driver: 'custom_http' });
  const form = new FormData();
  form.set('name', '自定义服务');
  form.set('headers', 'x-add: new\nAUTHORIZATION:');
  const request = readSpeechProfile(form, 'custom_http', 'binary_wav', true, profile);
  expect(request).toMatchObject({
    preserveSecret: true,
    profile: { headers: { 'x-add': 'new', authorization: '' } },
  });
  expect(request.profile.bodyTemplate).toBeUndefined();
  const html = renderToStaticMarkup(
    <SpeechProfileForm profile={profile} send={send} close={close} />,
  );
  expect(html).toContain('响应格式');
  expect(html).toContain('请求头');
  expect(html).toContain('请求体模板');
  expect(html).toContain('留空值可删除该请求头');
});

it('本地 MCP 表单支持结构化启动参数与可选语言，说明语速由服务决定且提交时忽略旧语速', () => {
  const profile = SpeechProfileSummarySchema.parse({
    ...profiles[0],
    driver: 'mcp_speech',
    language: 'Chinese',
    speed: 1.4,
  });
  const html = renderToStaticMarkup(
    <SpeechProfileForm profile={profile} send={send} close={close} />,
  );
  expect(html).toContain('语速由本地 MCP 服务决定');
  expect(html).toContain('name="mcpCommand"');
  expect(html).toContain('name="mcpArgs"');
  expect(html).toContain('name="mcpToolName"');
  expect(html).toContain('name="mcpProcessing"');
  expect(html).toContain('name="mcpSeed"');
  expect(html).toContain('name="language"');
  expect(html).toContain('Chinese');
  expect(html).not.toContain('name="speed"');

  const form = new FormData();
  form.set('name', '本机');
  form.set('speed', '1.4');
  form.set('voice', 'my-clone');
  form.set('language', 'Chinese');
  form.set('mcpCommand', '/opt/venv/bin/python');
  form.set('mcpArgs', 'server.py --port 9000');
  form.set('mcpToolName', 'generate_voiceover');
  form.set('mcpProcessing', 'clarity');
  form.set('mcpSeed', '42');
  const request = readSpeechProfile(form, 'mcp_speech', 'binary_wav', true, profile);
  expect(request.profile.speed).toBeUndefined();
  expect(request.profile).toMatchObject({
    driver: 'mcp_speech',
    voice: 'my-clone',
    language: 'Chinese',
    extra: {
      command: '/opt/venv/bin/python',
      args: 'server.py --port 9000',
      toolName: 'generate_voiceover',
      processing: 'clarity',
      seed: 42,
    },
  });

  // 坏 seed 给出明确错误。
  const badForm = new FormData();
  badForm.set('name', '本机');
  badForm.set('mcpSeed', '1.5');
  expect(() => readSpeechProfile(badForm, 'mcp_speech', 'binary_wav', true, profile)).toThrow(
    '随机种子须为整数',
  );
});

it('配音设置页展示旧配置迁移告警，并对未配命令的 MCP 档展示准确待配置提示', () => {
  const unconfiguredMcp = SpeechProfileSummarySchema.parse({
    id: 'mcp-draft',
    driver: 'mcp_speech',
    name: '未完 MCP',
    enabled: true,
    configured: false,
    hasSecret: false,
    supportsTimestamps: true,
  });
  const html = renderSettings({
    ...fixture('empty'),
    speechProfiles: [unconfiguredMcp],
    speechMigrationWarning: '旧版「本地 MCP 语音」配置缺少启动命令，未能自动迁移。',
  });
  expect(html).toContain('旧版配音配置迁移提示');
  expect(html).toContain('缺少启动命令');
  expect(html).toContain('待配置命令');
});

it.each(['stop', 'unmount'] as const)('试听 %s 会请求取消且忽略迟到的 WAV', async (action) => {
  type Wav = { mimeType: 'audio/wav'; bytes: Uint8Array };
  let resolvePending: ((wav: Wav) => void) | undefined;
  const pending = new Promise<Wav>((resolve) => {
    resolvePending = resolve;
  });
  const previewSpeechProfile = vi.fn((_: string, sample?: string) =>
    sample === '\0' ? Promise.reject(new Error('已停止试听')) : pending,
  );
  const bridge = new AudioPreviewBridge({ previewSpeechProfile });
  const decode = vi.fn();
  const closeContext = vi.fn(async () => {});
  vi.stubGlobal(
    'AudioContext',
    class {
      close = closeContext;
      decodeAudioData = decode;
      async resume() {}
    },
  );
  const effects: React.EffectCallback[] = [];
  const layout = vi.mocked(React.useLayoutEffect).mockImplementation((setup) => {
    effects.push(setup);
  });
  let preview: ReturnType<typeof useSpeechProfilePreview> | undefined;
  function Entry() {
    preview = useSpeechProfilePreview();
    return null;
  }
  try {
    renderToStaticMarkup(
      <AudioPreviewBridgeContext value={bridge}>
        <Entry />
      </AudioPreviewBridgeContext>,
    );
    const cleanup = effects[0]?.();
    const play = preview?.play('voice');
    expect(previewSpeechProfile).toHaveBeenCalledWith('voice', undefined);
    if (action === 'stop') preview?.stop();
    else cleanup?.();
    expect(previewSpeechProfile).toHaveBeenLastCalledWith('voice', '\0');
    expect(closeContext).toHaveBeenCalledOnce();
    resolvePending?.({ mimeType: 'audio/wav', bytes: new Uint8Array(44) });
    await play;
    expect(decode).not.toHaveBeenCalled();
  } finally {
    layout.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each([
  'Authorization: Bearer test:token\nX-Custom: value',
  '{"Authorization":"Bearer test:token","X-Custom":"value"}',
])('自定义 HTTP 解析请求头并只提交响应格式对应字段', (headers) => {
  const form = new FormData();
  form.set('name', '本地测试');
  form.set('headers', headers);
  form.set('sampleRate', '44100');
  form.set('responseAudioPath', 'output.audio');
  const { profile } = readSpeechProfile(form, 'custom_http', 'pcm_16le', true, undefined);
  expect(profile.headers).toEqual({ authorization: 'Bearer test:token', 'x-custom': 'value' });
  expect(profile.sampleRate).toBe(44_100);
  expect(profile.responseAudioPath).toBeUndefined();
});

it('Windows 上系统免费朗读（macOS say）入口与表单项均按仅 macOS 可用降级禁用', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    platform: 'Win32',
  });
  try {
    const emptyHtml = renderSettings(fixture('empty'));
    expect(emptyHtml).toContain('系统免费朗读（仅 macOS 可用）');
    expect(emptyHtml).toContain('配置云端配音');
    expect(emptyHtml).not.toContain('一键启用系统免费朗读');

    const formHtml = renderToStaticMarkup(<SpeechProfileForm send={send} close={close} />);
    expect(formHtml).toMatch(
      /<button(?=[^>]*role="radio")(?=[^>]*disabled="")[^>]*><strong>系统免费朗读<\/strong><small>仅 macOS 可用<\/small><\/button>/,
    );
    // 默认不再选中 system_say，改为默认云端驱动（豆包语音）。
    expect(formHtml).toContain('value="豆包语音"');

    const sayProfile = SpeechProfileSummarySchema.parse({
      id: 'say-1',
      driver: 'system_say',
      name: '系统免费朗读',
      voice: 'Tingting',
      enabled: true,
      configured: false,
      hasSecret: false,
      supportsTimestamps: false,
    });
    const listHtml = renderSettings({
      ...fixture('empty'),
      speechProfiles: [sayProfile],
      activeSpeechProfileId: null,
    });
    expect(listHtml).toContain('仅 macOS 可用');
    expect(listHtml).toMatch(/<button(?=[^>]*\bdisabled="")[^>]*>试听<\/button>/);
    expect(listHtml).toMatch(/<button(?=[^>]*\bdisabled="")[^>]*>设为默认<\/button>/);
  } finally {
    vi.unstubAllGlobals();
  }
});
