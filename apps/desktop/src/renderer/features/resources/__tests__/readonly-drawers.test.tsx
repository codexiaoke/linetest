import { BGM_PRESET_CATALOG, SFX_PRESET_CATALOG } from '@linetest/contracts';
import { useState, isValidElement, type ComponentProps } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { buildElementClip, DirectorComposerContext } from '../../../shared/model';
import { AssetsTab } from '../tabs/AssetsTab';
import { AudioTab } from '../tabs/AudioTab';
import { ComponentsTab } from '../tabs/ComponentsTab';
import { EffectsTab } from '../tabs/EffectsTab';
import { NotesTab } from '../tabs/NotesTab';
import { ScriptTab } from '../tabs/ScriptTab';
import { TransitionsTab } from '../tabs/TransitionsTab';
import { resourceProps } from './resource-fixture';

vi.mock('react', { spy: true });
vi.mock('react/jsx-dev-runtime', { spy: true });
vi.mock('../model/useAudioPreview', () => ({
  useAudioPreview: () => ({
    canPreviewAsset: true,
    canPreviewPreset: true,
    stop: vi.fn(),
    togglePreset: vi.fn(),
    toggleAsset: vi.fn(),
  }),
}));

it.each([
  ['素材', AssetsTab],
  ['元素', ComponentsTab],
  ['音频', AudioTab],
  ['字幕', ScriptTab],
  ['特效', EffectsTab],
  ['转场', TransitionsTab],
  ['批注', NotesTab],
] as const)('%s 抽屉点击按钮不直发剪辑命令，可拖入抽屉提供拖拽源', (name, Panel) => {
  const props = resourceProps();
  const clip = props.view.work.tracks[0]?.clips[0];
  if (!clip) throw Error('缺少主画面');
  const sentence = buildElementClip('narration', 0, 'sentence');
  const assets = (['audio', 'video'] as const).map((kind) => ({
    kind,
    id: kind,
    sha256: 'a'.repeat(64),
    licenseStatus: 'owned' as const,
    location: { kind: 'archived' as const, path: 'assets/' + kind },
  }));
  const { work, timeline } = props.view;
  const view = {
    ...props.view,
    work: {
      ...work,
      assets,
      tracks: work.tracks.map((t) => (t.kind === 'voice' ? { ...t, clips: [sentence] } : t)),
      annotations: [{ id: 'note', atTick: 0, text: '开头再短一点', status: 'open' as const }],
    },
    timeline: {
      ...timeline,
      clips: [
        ...timeline.clips,
        {
          clipId: sentence.id,
          trackId: 'voice',
          startFrame: 0,
          endFrame: 96,
          range: sentence.range,
        },
      ],
    },
  };
  const api = { suggest: vi.fn(), addReference: vi.fn(), setSelectionReferences: vi.fn() };
  const factory = vi.mocked(jsxDEV).mockClear();
  if (name === '音频') vi.mocked(useState).mockImplementationOnce(() => ['sfx', vi.fn()]);
  const html = renderToStaticMarkup(
    <DirectorComposerContext value={api}>
      <Panel {...props} view={view} clip={clip} onOpenCapture={vi.fn()} />
    </DirectorComposerContext>,
  );
  expect(html).not.toMatch(/role="slider"|role="switch"/);
  const supportsDrag = ['素材', '元素', '音频', '特效', '转场'].includes(name);
  expect(html.includes('draggable="true"')).toBe(supportsDrag);
  let buttons = 0;
  for (const { value } of factory.mock.results) {
    if (!isValidElement<ComponentProps<'button'>>(value) || value.type !== 'button') continue;
    buttons++;
    if (!value.props.disabled && value.props.onClick)
      Reflect.apply(value.props.onClick, undefined, []);
  }
  expect(buttons).toBe(html.match(/<button\b/g)?.length ?? 0);
  const suggestions = api.suggest.mock.calls.map(([text]) => text);
  if (name === '音频') {
    expect(suggestions).toEqual([
      ...BGM_PRESET_CATALOG.map(({ label }) => '底乐用「' + label + '」'),
      ...SFX_PRESET_CATALOG.map(({ label }) => '加「' + label + '」音效'),
    ]);
  } else if (name === '元素' || name === '特效' || name === '转场') {
    const labels = Array.from(
      html.matchAll(
        /<article[^>]*data-kind=[^>]*>.*?<span class="[^"]*label[^"]*">([^<]+)<\/span>/gs,
      ),
      (match) => match[1],
    );
    expect(labels.length).toBeGreaterThan(0);
    expect(suggestions).toEqual(
      labels.map((label) => '用「' + label + '」' + (name === '元素' ? '' : name)),
    );
    if (name === '元素') {
      // 模板包导入只更新个人目录，不改变当前作品的剪辑。
      expect(props.send).toHaveBeenCalledOnce();
    } else expect(props.send).not.toHaveBeenCalled();
  } else expect(suggestions).toEqual([]);
  for (const [request] of props.send.mock.calls) {
    // 审片反馈和素材授权是批注页保留的人工审校操作，均不改变剪辑。
    if (name === '元素') {
      expect(request).toStrictEqual({ type: 'import_template_pack' });
    } else if (name === '批注' && request.type === 'command') {
      expect(['add_annotation', 'update_annotation', 'update_asset']).toContain(
        request.command.type,
      );
    } else {
      expect(['素材', '音频']).toContain(name);
      expect(request).toStrictEqual({ type: 'import_asset' });
    }
  }
});
