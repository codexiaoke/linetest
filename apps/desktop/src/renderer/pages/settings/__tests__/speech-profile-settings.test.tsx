import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import {
  SpeechDriverKindSchema,
  SpeechProfileSummarySchema,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { SettingsPage } from '../SettingsPage';
import { SpeechProfileForm } from '../SpeechProfileForm';
import { readSpeechProfile } from '../speech-profile-fields';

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

it('语音配置路由显示新建入口、凭据保存范围与空态', () => {
  const html = renderSettings(fixture('empty'));
  for (const expected of [
    '语音配置',
    'config.json',
    '凭据不会进入作品目录',
    '暂无语音配置',
    '新建语音配置',
  ])
    expect(html).toContain(expected);
});

it('配置表单提供全部 11 项服务并显示所选服务说明', () => {
  const select = vi.spyOn(ui, 'Select');
  try {
    const html = renderToStaticMarkup(<SpeechProfileForm send={send} close={close} />);
    const field = select.mock.calls.find(([props]) => props['aria-label'] === '语音服务')?.[0];
    expect(field?.options.map(({ value }) => value)).toEqual(SpeechDriverKindSchema.options);
    expect(field?.options.map(({ label }) => label)).toEqual([
      'OpenAI 兼容',
      '豆包语音',
      'MiniMax T2A',
      '阿里百炼 CosyVoice',
      'Azure Speech',
      'ElevenLabs',
      'Fish Audio',
      'Google Cloud TTS',
      '本地 MCP 克隆语音',
      'macOS 系统免费语音',
      '自定义 HTTP 接口',
    ]);
    expect(html).toContain('macOS 系统免费语音');
    expect(html).toContain('Tingting');
    expect(html).not.toContain('type="password"');
  } finally {
    select.mockRestore();
  }
});

it('已有配置只展示公开摘要，密码框留空且未连接桥接时禁用试听', () => {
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
  for (const expected of ['中文讲解', 'public-voice', '默认', '支持词级时间戳', '未连接语音试听'])
    expect(html).toContain(expected);
  expect(html).not.toContain('synthetic-');
  const form = renderToStaticMarkup(
    <SpeechProfileForm profile={enriched} send={send} close={close} />,
  );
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
  expect(replaced.preserveSecret).toBe(false);
  expect(replaced.profile.apiKey).toBe('synthetic-replacement');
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
