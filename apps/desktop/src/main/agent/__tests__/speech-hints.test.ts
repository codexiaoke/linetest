import {
  UNCONFIGURED_SPEECH_ENGINE,
  VideoToolSchemas,
  type SpeechProfileSummary,
} from '@linetest/contracts';
import { expect, it } from 'vitest';
import { buildSpeechEngineHint } from '../video-tools/read/speech-hints.js';
import { openWork, speechProfile, tokenSecrets } from './director-tools-harness.js';

const miniMax = {
  id: 'minimax',
  driver: 'minimax_tts',
  enabled: true,
  name: '讲解 private-minimax-key',
  apiKey: 'private-minimax-key',
  voice: 'male-qn-qingse',
} as const;

it('inspect_work 优先按激活档推荐逐句情绪、语速和音色，配置凭据不出宿主', async () => {
  const { host, outline } = await openWork();
  await host.dispatch({ type: 'save_speech_profile', profile: miniMax });
  await host.dispatch({ type: 'set_active_speech_profile', profileId: miniMax.id });
  const { inventory } = await outline();
  const hint = inventory?.speechEngine.hint;
  expect(hint).toMatch(/emotion.*curious.*calm/);
  expect(hint).toMatch(/speed.*1\.12.*1\.22/);
  expect(hint).toContain('早期基础音色');
  expect(hint).toContain('Chinese_casual_instructor_nv1');
  expect(hint).toContain('Chinese (Mandarin)_Crisp_Girl');
  for (const secret of [...tokenSecrets, miniMax.apiKey, 'apiKey', 'headers']) {
    expect(JSON.stringify(inventory)).not.toContain(secret);
  }
});

it('已用表现力音色时只提示情绪和语速', async () => {
  const { host, outline } = await openWork();
  const profile = { ...miniMax, voice: 'Chinese_casual_instructor_nv1' };
  await host.dispatch({ type: 'save_speech_profile', profile });
  await host.dispatch({ type: 'set_active_speech_profile', profileId: profile.id });
  const hint = (await outline()).inventory?.speechEngine.hint;
  expect(hint).toMatch(/emotion.*speed/);
  expect(hint).not.toContain('早期基础音色');
});

it('默认档停用时跳过不可用档，按首个可用档的空音色提示', async () => {
  const { host, outline } = await openWork();
  await host.dispatch({ type: 'delete_speech_profile', profileId: speechProfile.id });
  await host.dispatch({
    type: 'save_speech_profile',
    profile: { ...miniMax, enabled: false, voice: 'custom' },
  });
  await host.dispatch({ type: 'set_active_speech_profile', profileId: miniMax.id });
  await host.dispatch({
    type: 'save_speech_profile',
    profile: { ...miniMax, id: 'fallback', voice: ' ' },
  });
  expect((await outline()).inventory?.speechEngine.hint).toContain('早期基础音色');
});

const summary: SpeechProfileSummary = {
  id: 'test',
  name: '测试',
  driver: 'minimax_tts',
  enabled: true,
  configured: true,
  hasSecret: true,
  supportsTimestamps: false,
};

it('引擎未配置、缺少可用档或驱动能力未知时不提示', () => {
  expect(buildSpeechEngineHint(UNCONFIGURED_SPEECH_ENGINE, summary)).toBeUndefined();
  const engine = { configured: true };
  expect(buildSpeechEngineHint(engine, undefined)).toBeUndefined();
  expect(buildSpeechEngineHint(engine, { ...summary, configured: false })).toBeUndefined();
  expect(buildSpeechEngineHint(engine, { ...summary, driver: 'mcp_speech' })).toBeUndefined();
});

it.each([
  'doubao_tts',
  'elevenlabs_tts',
  'dashscope_cosyvoice',
  'azure_speech',
  'openai_compat',
  'fish_audio',
] as const)('%s 仅给出通用的语速和驱动能力提示', (driver) => {
  const hint = buildSpeechEngineHint({ configured: true }, { ...summary, driver });
  expect(hint).toMatch(/speed.*1\.1.*1\.2.*emotion.*voice/);
  expect(hint).not.toContain('curious');
});

it('inspect_work 拒绝预览视频时明确源码目录和预览工具', async () => {
  const input = { path: '.linetest/agent-preview/preview-123.mp4' };
  const parsed = VideoToolSchemas.inspect_work.input.safeParse(input);
  expect(parsed.success).toBe(false);
  const guidance = /scenes\/.*scenes\/\.staging\/.*源码.*preview_canvas/;
  expect(parsed.error?.issues[0]?.message).toMatch(guidance);
  const { call } = await openWork();
  await expect(call('inspect_work', input)).rejects.toThrow(guidance);
});
