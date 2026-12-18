import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AssetRecord } from '@linetest/contracts';
import { DirectorComposerContext } from '../../../shared/model';
import { TranscriptLines } from '../components/AssetTranscript';
import {
  buildTalkingHeadCutPrompt,
  classifyTranscriptLines,
  summarizeTranscriptSelection,
} from '../model/transcript-review';
import { renderActions } from './resource-fixture';

vi.mock('react', { spy: true });
afterEach(() => vi.restoreAllMocks());

const asset: AssetRecord = {
  id: 'talk',
  kind: 'video',
  sha256: 'a'.repeat(64),
  location: { kind: 'external', path: '/synthetic/讲解.mp4' },
  licenseStatus: 'owned',
};
const intro = { startTick: 0, endTick: 60000, text: '欢迎大家' };
const filler = { startTick: 60000, endTick: 75000, text: '嗯…' };
const end = { startTick: 90000, endTick: 180000, text: '下次见！' };
const lines = [intro, filler, end];
const cleanSegments = [intro, end];
const { items } = classifyTranscriptLines(lines, cleanSegments);

it('相邻两遍重说只保留后一遍，建议不改原句、时间和引用序号', () => {
  const second = { ...intro, startTick: 75000, endTick: 135000 };
  const first = { ...intro, startTick: 15000, endTick: 75000 };
  const original = [first, second, { ...end, startTick: 135000, segmentIndex: 8 }];
  const result = classifyTranscriptLines(original, [second]);
  expect(result.hasCleanSuggestions).toBe(true);
  expect(result.items).toEqual([
    { ...first, segmentIndex: 0, suggestedKeep: false },
    { ...second, segmentIndex: 1, suggestedKeep: true },
    { ...end, startTick: 135000, segmentIndex: 8, suggestedKeep: false },
  ]);
  expect(first).not.toHaveProperty('suggestedKeep');
  expect(items.map((item) => item.suggestedKeep)).toEqual([true, false, true]);
});

it.each([
  [36000, 72000, '裁过的开头', true],
  [36001, 72000, '裁过的开头', false],
  [30000, 31000, '短语', true],
  [59000, 80000, ' 欢迎，大家！', true],
  [60000, 90000, '欢迎大家', false],
] as const)(
  '匹配覆盖四成、完全包含或有交集的归一化同文 %i–%i',
  (startTick, endTick, text, expected) => {
    const result = classifyTranscriptLines([intro], [{ startTick, endTick, text }]);
    expect(result.items[0]?.suggestedKeep).toBe(expected);
  },
);

it('旧缓存未计算建议时全部保留，已计算但没有保留段时全部标为建议剔除', () => {
  const missing = classifyTranscriptLines(lines);
  expect(missing.hasCleanSuggestions).toBe(false);
  expect(missing.items.every((item) => item.suggestedKeep)).toBe(true);
  const empty = classifyTranscriptLines(lines, []);
  expect(empty.hasCleanSuggestions).toBe(true);
  expect(empty.items.every((item) => !item.suggestedKeep)).toBe(true);
});

it('统计仅计算原句时长，排除空白、无关序号，手动删留不改变建议数量', () => {
  expect(summarizeTranscriptSelection(items, new Set([1, 15]))).toEqual({
    totalCount: 3,
    keptCount: 1,
    cutCount: 2,
    suggestedCutCount: 1,
    originalDurationTicks: 165000,
    keptDurationTicks: 15000,
    savedDurationTicks: 150000,
  });
  expect(summarizeTranscriptSelection([], new Set()).savedDurationTicks).toBe(0);
  expect(summarizeTranscriptSelection(items, new Set([0, 1, 2])).savedDurationTicks).toBe(0);
});

it('精剪草稿按原始句序列出保留范围和剔除摘录，逐段交给导演', () => {
  const prompt = buildTalkingHeadCutPrompt('讲解.mp4', items, new Set([2, 0]));
  for (const part of [
    '讲解.mp4',
    '保留第 1、3 句',
    '剔除第 2 句“嗯…”',
    '[[0,1],[1.5,3]]',
    'place_media',
    'syncVoice: true',
    'enhanceVoice: true',
    '修改卡',
  ])
    expect(prompt).toContain(part);
});

it('全留时仍去长气口并美化人声，全剔除和空转写都不生成草稿', () => {
  const prompt = buildTalkingHeadCutPrompt('讲解.mp4', items, new Set([0, 1, 2]));
  expect(prompt).toContain('保留全部 3 句');
  expect(prompt).toContain('去掉长气口');
  expect(prompt).toContain('分离原声、同步字幕并美化人声');
  expect(buildTalkingHeadCutPrompt('讲解.mp4', items, new Set())).toBeUndefined();
  expect(buildTalkingHeadCutPrompt('讲解.mp4', [], new Set([0]))).toBeUndefined();
});

/** 与抽屉测试一样，将真实按钮事件写回的状态交给下一次静态渲染。 */
function review() {
  const api = { suggest: vi.fn(), addReference: vi.fn(), setSelectionReferences: vi.fn() };
  let filter: unknown;
  let selection: unknown;
  function draw() {
    const state = vi.mocked(React.useState);
    state.mockImplementationOnce((initial?: unknown) => [
      filter ?? initial,
      (next: unknown) => {
        filter = next;
      },
    ]);
    state.mockImplementationOnce(() => [
      selection,
      (next: unknown) => {
        selection = next;
      },
    ]);
    return renderActions(
      <DirectorComposerContext value={api}>
        <TranscriptLines {...{ asset, lines, cleanSegments }} reviewable />
      </DirectorComposerContext>,
    );
  }
  return { api, draw };
}

it('按建议初始化，逐句勾选、全选和恢复建议同步更新摘要与草稿反馈', () => {
  const { draw, api } = review();
  const initial = draw();
  expect(initial.html).toContain('保留 2 / 3 句');
  expect(initial.html).toContain('预计精简 0.25 秒');
  expect(initial.html).toContain('data-cut="true"');
  expect(initial.html).toContain('>建议剔除<');
  expect(initial.html).toContain('aria-label="保留第 2 句" aria-pressed="false"');
  initial.click('保留第 1 句');
  expect(draw().html).toContain('保留 1 / 3 句');
  draw().click('保留第 2 句');
  expect(draw().html).toContain('预计精简 1 秒');
  draw().click('交给导演精剪');
  expect(api.suggest).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('保留第 2、3 句'));
  expect(draw().html).toContain('已填入导演输入框');
  draw().click('全选');
  expect(draw().html).toContain('保留 3 / 3 句');
  expect(draw().html).not.toMatch(/预计精简|已填入导演输入框/);
  draw().click('按建议');
  expect(draw().html).toContain('保留 2 / 3 句');
  expect(draw().html).toContain('aria-label="保留第 2 句" aria-pressed="false"');
});

it('筛选只改变可见行，引用仍按原编号，交给导演时包含隐藏的保留句', () => {
  const { draw, api } = review();
  draw().click('仅保留');
  expect(draw().html).not.toContain(filler.text);
  expect(draw().html).toContain(end.text);
  draw().click('引用台词 第 3 句');
  expect(api.addReference).toHaveBeenCalledExactlyOnceWith({
    kind: 'transcript',
    assetId: asset.id,
    segmentIndex: 2,
    label: '“下次见！”',
  });
  draw().click('已剔除');
  expect(draw().html).toContain(filler.text);
  expect(draw().html).not.toContain(intro.text);
  draw().click('交给导演精剪');
  expect(api.suggest).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('保留第 1、3 句'));
  draw().click('保留第 2 句');
  expect(draw().html).toContain('没有剔除的句子');
  draw().click('全部');
  for (const line of lines) expect(draw().html).toContain(line.text);
});

it('全部剔除或未接入导演时禁用精剪，空列表不显示工具条', () => {
  const { draw, api } = review();
  draw().click('保留第 1 句');
  draw().click('保留第 3 句');
  expect(draw().html).toContain('至少保留 1 句');
  expect(() => draw().click('交给导演精剪')).toThrow('无法点击');
  expect(api.suggest).not.toHaveBeenCalled();
  expect(api.addReference).not.toHaveBeenCalled();
  const disconnected = renderActions(<TranscriptLines asset={asset} lines={lines} reviewable />);
  expect(disconnected.html).toContain('保留 3 / 3 句');
  expect(disconnected.html).not.toContain('按建议');
  expect(() => disconnected.click('交给导演精剪')).toThrow('无法点击');
  const empty = renderActions(<TranscriptLines asset={asset} lines={[]} reviewable />);
  expect(empty.html).not.toContain('交给导演精剪');
});
