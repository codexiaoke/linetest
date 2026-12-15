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
import * as ui from '../../../shared/ui';
import { AudioPreviewBridge, AudioPreviewBridgeContext } from '../../../shared/state';
import { SettingsPage } from '../SettingsPage';
import { SpeechProfileCard } from '../SpeechProfileCard';
import { SpeechProfileForm } from '../SpeechProfileForm';
import {
  DEVELOPER_DRIVERS,
  RECOMMENDED_DRIVERS,
  SPEECH_DRIVERS,
  readSpeechProfile,
} from '../speech-profile-fields';
import { useSpeechProfilePreview } from '../speech/useSpeechProfilePreview';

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

it('空态配音页提供离线模型库与云端配音入口，不暴露底层文件名', () => {
  const html = renderSettings(fixture('empty'));
  for (const expected of [
    '配音',
    '还没有配置配音',
    '获取本地离线配音',
    '配置云端配音',
    '本地离线配音模型',
  ])
    expect(html).toContain(expected);
  expect(html).not.toContain('config.json');
});

it('配音弹窗以卡片覆盖全部服务并提供推荐音色点选', () => {
  expect(RECOMMENDED_DRIVERS).toContain('local_model');
  expect(DEVELOPER_DRIVERS).toEqual(['custom_http', 'mcp_speech']);
  const allDrivers = [...RECOMMENDED_DRIVERS, ...DEVELOPER_DRIVERS];
  expect(new Set(allDrivers)).toEqual(new Set(SpeechDriverKindSchema.options));
  const html = renderToStaticMarkup(<SpeechProfileForm send={send} close={close} />);
  for (const id of SpeechDriverKindSchema.options) {
    expect(html).toContain(SPEECH_DRIVERS[id].label);
  }
  expect(html).toContain('离线免费 · 隐私本机');
  expect(html).toMatch(/aria-expanded="false"[^>]*>.*?高级 \/ 开发者接口<\/button>/);
  const presets = renderToStaticMarkup(
    <SpeechProfileForm initialDriver="openai_compat" send={send} close={close} />,
  );
  expect(presets).toContain('推荐音色');
  expect(presets).toContain('Alloy');
  expect(html).toContain('role="slider"');
  expect(html).toMatch(
    /<input(?=[^>]*name="accessToken")(?=[^>]*type="password")(?![^>]*value=)[^>]*>/,
  );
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
  const retained = readSpeechProfile({
    form,
    driver: profile.driver,
    responseMode: 'binary_wav',
    enabled: true,
    previous: profile,
  });
  expect(retained.preserveSecret).toBe(true);
  expect(retained.profile.apiKey).toBeUndefined();
  expect(retained.profile.accessToken).toBeUndefined();
  form.set('apiKey', 'synthetic-replacement');
  const replaced = readSpeechProfile({
    form,
    driver: profile.driver,
    responseMode: 'binary_wav',
    enabled: true,
    previous: profile,
  });
  expect(replaced.preserveSecret).toBe(true);
  expect(replaced.profile.apiKey).toBe('synthetic-replacement');
});

it('编辑自定义请求时逐项提交请求头，保留空值删除指令和其余配置', () => {
  const profile = SpeechProfileSummarySchema.parse({ ...profiles[0], driver: 'custom_http' });
  const form = new FormData();
  form.set('name', '自定义服务');
  form.set('headers', 'x-add: new\nAUTHORIZATION:');
  const request = readSpeechProfile({
    form,
    driver: 'custom_http',
    responseMode: 'binary_wav',
    enabled: true,
    previous: profile,
  });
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
  const request = readSpeechProfile({
    form,
    driver: 'mcp_speech',
    responseMode: 'binary_wav',
    enabled: true,
    previous: profile,
  });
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
  expect(() =>
    readSpeechProfile({
      form: badForm,
      driver: 'mcp_speech',
      responseMode: 'binary_wav',
      enabled: true,
      previous: profile,
    }),
  ).toThrow('随机种子须为整数');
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
  const { profile } = readSpeechProfile({
    form,
    driver: 'custom_http',
    responseMode: 'pcm_16le',
    enabled: true,
    previous: undefined,
  });
  expect(profile.headers).toEqual({ authorization: 'Bearer test:token', 'x-custom': 'value' });
  expect(profile.sampleRate).toBe(44_100);
  expect(profile.responseAudioPath).toBeUndefined();
});

it.each(['MacIntel', 'Win32'])(
  '%s 默认选中豆包，未配置本地命令时不能试听或设为默认',
  (platform) => {
    vi.stubGlobal('navigator', { platform });
    try {
      const form = renderToStaticMarkup(<SpeechProfileForm send={send} close={close} />);
      expect(form).toMatch(
        /<button(?=[^>]*role="radio")(?=[^>]*aria-checked="true")[^>]*><strong>豆包语音<\/strong>/,
      );
      expect(form).toContain('value="豆包语音"');
      const local = SpeechProfileSummarySchema.parse({
        id: 'local',
        driver: 'mcp_speech',
        name: '本地克隆语音',
        enabled: true,
        configured: false,
        hasSecret: false,
        supportsTimestamps: true,
      });
      const listHtml = renderSettings({
        ...fixture('empty'),
        speechProfiles: [local],
        activeSpeechProfileId: null,
      });
      expect(listHtml).toContain('待配置命令');
      expect(listHtml).toMatch(/<button(?=[^>]*\bdisabled="")[^>]*>试听<\/button>/);
      expect(listHtml).toMatch(/<button(?=[^>]*\bdisabled="")[^>]*>设为默认<\/button>/);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it('MiniMax 新档国内、旧档海外，自定义地址优先，其他服务不出现站点选项', () => {
  const previous = SpeechProfileSummarySchema.parse({ ...profiles[0], driver: 'minimax_tts' });
  const form = (profile?: typeof previous) =>
    renderToStaticMarkup(
      <SpeechProfileForm profile={profile} initialDriver="minimax_tts" send={send} close={close} />,
    );
  expect(form()).toContain('密钥在哪个站申请的，就选哪个。');
  expect(form()).toMatch(/aria-pressed="true"[^>]*>国内（minimaxi.com）/u);
  expect(form(previous)).toMatch(/aria-pressed="true"[^>]*>海外（minimax.io）/u);
  const custom = form({ ...previous, site: 'cn', baseUrl: 'https://proxy.test' });
  expect(custom).toContain('自定义地址');
  expect(custom).toContain('接口地址');
  expect(custom).not.toContain('海外（minimax.io）');
  expect(form({ ...previous, driver: 'dashscope_cosyvoice' })).not.toContain('服务站点');
  const fields = new FormData();
  fields.set('name', '测试');
  const submit = (profile?: typeof previous) =>
    readSpeechProfile({
      form: fields,
      driver: 'minimax_tts',
      responseMode: 'binary_wav',
      enabled: true,
      previous: profile,
    });
  expect(submit().profile.site).toBe('cn');
  expect(submit(previous).profile.site).toBe('global');
  fields.set('site', 'cn');
  expect(submit(previous)).toMatchObject({ preserveSecret: true, profile: { site: 'cn' } });
});

it.each([
  [
    'auth',
    'MiniMax说密钥无效。请检查密钥是否填对。也可能是站点选错了：密钥在哪个站申请的，就选哪个。',
  ],
  ['quota', 'MiniMax账户余额或额度不足。'],
  ['rate_limit', '请求太频繁，请稍后再试。'],
  ['invalid_input', 'MiniMax不认这个音色或参数，请换一个音色试试。'],
  ['network', '连不上MiniMax，请检查网络或代理。'],
  ['server', 'MiniMax服务暂时出错，请稍后再试。'],
  ['other', '试听失败，请检查配置后重试。'],
  ['playback', '声音生成好了，但播放失败，请检查扬声器。'],
] as const)('试听卡片按 %s 显示对应提示', (reason, message) => {
  function card(driver: 'minimax_tts' | 'elevenlabs_tts') {
    const profile = SpeechProfileSummarySchema.parse({ ...profiles[0], driver });
    return renderToStaticMarkup(
      <SpeechProfileCard
        profile={profile}
        isDefault={false}
        preview={{
          available: true,
          state: { profileId: profile.id, status: 'error', reason },
          play: async () => {},
          stop: close,
        }}
        onEdit={close}
        onDelete={close}
        onMakeDefault={close}
        busy={false}
      />,
    );
  }
  expect(card('minimax_tts')).toContain(message);
  if (reason === 'auth') {
    expect(card('elevenlabs_tts')).toContain('ElevenLabs说密钥无效。请检查密钥是否填对。');
    expect(card('elevenlabs_tts')).not.toContain('站点选错');
  }
});

it.each(['auth', 'playback', 'other'] as const)(
  '试听桥区分合成、播放和通信失败 %s 并释放音频设备',
  async (reason) => {
    const previewSpeechProfile = vi.fn(async () => {
      if (reason === 'auth') return { reason };
      if (reason === 'other') throw Error('synthetic-private');
      return { mimeType: 'audio/wav' as const, bytes: new Uint8Array(44) };
    });
    const bridge = new AudioPreviewBridge({ previewSpeechProfile });
    const release = vi.fn(async () => {});
    const decode = vi.fn(async () => {
      throw Error('decode');
    });
    vi.stubGlobal(
      'AudioContext',
      class {
        close = release;
        decodeAudioData = decode;
        async resume() {}
      },
    );
    const setState = vi.fn();
    vi.mocked(React.useState).mockReturnValueOnce([undefined, setState]);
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
      await preview?.play('voice');
      expect(setState).toHaveBeenLastCalledWith({ profileId: 'voice', status: 'error', reason });
      expect(decode).toHaveBeenCalledTimes(reason === 'playback' ? 1 : 0);
      expect(release).toHaveBeenCalledOnce();
      expect(previewSpeechProfile).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it('编辑刚刚试听失败的配置时清除旧提示', () => {
  const buttons = vi.spyOn(ui, 'Button');
  const profile = SpeechProfileSummarySchema.parse({ ...profiles[0], driver: 'minimax_tts' });
  const stop = vi.fn();
  const edit = vi.fn();
  try {
    renderToStaticMarkup(
      <SpeechProfileCard
        profile={profile}
        isDefault={false}
        preview={{
          available: true,
          state: { profileId: profile.id, status: 'error', reason: 'auth' },
          play: async () => {},
          stop,
        }}
        onEdit={edit}
        onDelete={close}
        onMakeDefault={close}
        busy={false}
      />,
    );
    const action = buttons.mock.calls.find(([props]) => props.children === '编辑')?.[0].onClick;
    if (!action) throw Error('缺少编辑入口');
    Reflect.apply(action, undefined, []);
    expect(stop).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledOnce();
  } finally {
    buttons.mockRestore();
  }
});
