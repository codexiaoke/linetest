import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SpeechProfileSummarySchema } from '@linetest/contracts';
import * as ui from '../../../shared/ui';
import { PronunciationDialog } from '../PronunciationDialog';
import { ScriptTab } from '../ScriptTab';
import { useNarrationTasks, type NarrationOptions } from '../useNarrationTasks';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react/jsx-dev-runtime', { spy: true });

const profile = SpeechProfileSummarySchema.parse({
  id: 'voice',
  driver: 'system_say',
  name: '中文讲解',
  enabled: true,
  configured: true,
  hasSecret: false,
  supportsTimestamps: false,
});

it('字幕抽屉展示可用配置、排时策略、语速及录音和词典入口', () => {
  const select = vi.spyOn(ui, 'Select');
  try {
    const html = renderToStaticMarkup(
      <ScriptTab
        {...resourceProps()}
        speechProfiles={[profile, { ...profile, id: 'disabled', enabled: false }]}
        activeSpeechProfileId={profile.id}
        tasks={{ progress: undefined, generate: vi.fn() }}
      />,
    );
    for (const expected of [
      '语音配置档',
      '默认配置 · 中文讲解',
      '旁白变长排时策略',
      '顺延后续',
      '配音语速',
      '1.0×',
      '保留上一版候选',
      '读音词典 (N)',
      '录制口播',
    ])
      expect(html).toContain(expected);
    const props = select.mock.calls.map(([field]) => field);
    expect(props.find((field) => field['aria-label'] === '语音配置档')?.options).toEqual([
      { value: '', label: '默认配置 · 中文讲解' },
      { value: profile.id, label: profile.name },
    ]);
    expect(
      props.find((field) => field['aria-label'] === '旁白变长排时策略')?.options,
    ).toContainEqual({ value: 'compress_gaps', label: '压缩句间空白' });
  } finally {
    select.mockRestore();
  }
});

it('逐句任务将选定参数传给每句，支持完整参数和默认调用', async () => {
  const { send } = resourceProps();
  send.mockResolvedValue(true);
  const options = {
    profileId: 'voice',
    speed: 1.25,
    retimeStrategy: 'compress_gaps',
    keepPreviousTake: true,
  } satisfies NarrationOptions;
  const jobs: Promise<void>[] = [];
  function TaskEntry() {
    const { generate } = useNarrationTasks(send, true);
    return (
      <>
        <ui.Button onClick={() => jobs.push(generate(['one', 'two'], options))}>
          带参数配音
        </ui.Button>
        <ui.Button onClick={() => jobs.push(generate(['three']))}>默认配音</ui.Button>
      </>
    );
  }
  const { click } = renderActions(<TaskEntry />);
  click('带参数配音');
  await jobs[0];
  click('默认配音');
  await jobs[1];
  expect(send.mock.calls.map(([request]) => request)).toEqual([
    { type: 'generate_tts', clipId: 'one', ...options },
    { type: 'generate_tts', clipId: 'two', ...options },
    { type: 'generate_tts', clipId: 'three' },
  ]);
});

it('词典显示已有规则、大小写状态和空态，并通过作品命令保存', async () => {
  const { send } = resourceProps();
  send.mockResolvedValue(true);
  const close = vi.fn();
  const rules = [{ id: 'redis', term: 'Redis', reading: '瑞迪斯', caseSensitive: true }];
  const existing = renderActions(<PronunciationDialog rules={rules} send={send} close={close} />);
  expect(existing.html).toContain('读音词典');
  expect(existing.html).toContain('value="Redis"');
  expect(existing.html).toContain('value="瑞迪斯"');
  expect(existing.html).toContain('aria-checked="true"');
  expect(existing.html).toContain('新增规则');
  expect(existing.html).toContain('删除规则 1');
  await existing.submit('读音词典规则');
  expect(send).toHaveBeenCalledWith({
    type: 'command',
    command: { type: 'set_pronunciation_dict', rules },
  });
  expect(close).toHaveBeenCalledOnce();
  const empty = renderToStaticMarkup(<PronunciationDialog rules={[]} send={send} close={close} />);
  expect(empty).toContain('暂无读音规则');
});
