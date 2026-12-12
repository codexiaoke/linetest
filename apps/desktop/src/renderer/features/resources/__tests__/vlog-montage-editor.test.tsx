import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  DesktopRequestSchema,
  type AssetRecord,
  type VlogMontagePreview,
} from '@linetest/contracts';
import { VlogMontagePreviewContext } from '../../../shared/state';
import * as ui from '../../../shared/ui';
import { AssetsTab } from '../AssetsTab';
import { VlogMontageEditor } from '../VlogMontageEditor';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react', { spy: true });
afterEach(() => vi.restoreAllMocks());
const asset = (id: string, kind: AssetRecord['kind'] = 'video'): AssetRecord => ({
  id,
  kind,
  sha256: 'a'.repeat(64),
  licenseStatus: 'owned',
  durationTicks: 300000,
  location: { kind: 'external', path: '/private/source/' + id },
});
function deferred<T>() {
  let complete: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  if (!complete) throw Error('缺少延迟响应回调');
  return { promise, resolve: complete };
}
const videos = Array.from({ length: 13 }, (_, i) => asset('镜头' + (i + 1)));
function propsWith(assets: AssetRecord[]) {
  const props = resourceProps();
  return { ...props, view: { ...props.view, work: { ...props.view.work, assets } } };
}

it('有视频时可往返素材列表与快剪，删除全部视频会退出快剪', () => {
  const props = propsWith(videos);
  const mode = vi.fn(),
    segmented = vi.spyOn(ui, 'SegmentedControl');
  function draw(active: string, listed = props) {
    vi.mocked(React.useState)
      .mockImplementationOnce(() => [undefined, vi.fn()])
      .mockImplementationOnce(() => ['all', vi.fn()])
      .mockImplementationOnce(() => [active, mode]);
    segmented.mockClear();
    return renderActions(<AssetsTab {...listed} />);
  }
  expect(draw('list').html).toContain('素材列表');
  segmented.mock.calls.find(([p]) => p.label === '素材模式')?.[0].onChange('montage');
  expect(mode).toHaveBeenCalledWith('montage');
  expect(draw('montage').html).toContain('生成 Vlog 粗剪');
  segmented.mock.calls.find(([p]) => p.label === '素材模式')?.[0].onChange('list');
  expect(mode).toHaveBeenLastCalledWith('list');
  mode.mockClear();
  expect(draw('montage', propsWith([asset('music', 'audio')])).html).not.toContain('Vlog 快剪');
  expect(mode).toHaveBeenCalledWith('list');
});

it('选镜排序、邮戳与风格驱动预览，只允许提交就绪的当前选项', async () => {
  const props = propsWith([
    ...videos,
    asset('原声', 'audio'),
    {
      ...asset('合成', 'audio'),
      location: { kind: 'archived', path: 'assets/bgm-coastal_breeze.wav' },
    },
  ]);
  const onApplied = vi.fn(),
    read = vi.fn<NonNullable<React.ContextType<typeof VlogMontagePreviewContext>>>();
  const preview: VlogMontagePreview = {
    clipCount: 12,
    totalDurationTicks: 1440000,
    startTick: 0,
    endTick: 1440000,
    bpm: 120,
    beatSynced: true,
    colorGrade: 'coastal_film',
    transitionCount: 11,
    overlayCount: 2,
    bgmLabel: '海风轻律动',
    ambienceEnabled: true,
    clips: [],
  };
  const late = deferred<VlogMontagePreview>();
  read.mockReturnValueOnce(late.promise).mockResolvedValue(preview);
  const selects = vi.spyOn(ui, 'Select'),
    fields = vi.spyOn(ui, 'TextField'),
    switches = vi.spyOn(ui, 'Switch');
  const slots: unknown[] = [];
  let cleanup: ReturnType<React.EffectCallback>, effectDeps: React.DependencyList | undefined;
  let memoDeps: React.DependencyList | undefined, memo: unknown;
  // 服务端渲染没有提交阶段；在每次交互后交接同一个组件的状态、记忆值和副作用。
  function draw(status: 'base' | 'preview' = 'base') {
    let slot = 0;
    function useSlot(initial?: unknown): [unknown, React.Dispatch<unknown>] {
      const i = slot++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [
        slots[i],
        (v: unknown) => {
          slots[i] = typeof v === 'function' ? v(slots[i]) : v;
        },
      ];
    }
    for (let i = 0; i < 4; i++) vi.mocked(React.useState).mockImplementationOnce(useSlot);
    vi.mocked(React.useMemo).mockImplementationOnce((create, deps) => {
      if (!memoDeps || !deps.every((v, i) => v === memoDeps?.[i])) {
        memoDeps = deps;
        memo = create();
      }
      return memo;
    });
    vi.mocked(React.useEffect).mockImplementationOnce((setup, deps) => {
      if (effectDeps && deps?.every((d, i) => d === effectDeps?.[i])) return;
      cleanup?.();
      effectDeps = deps;
      cleanup = setup();
    });
    selects.mockClear();
    fields.mockClear();
    switches.mockClear();
    return renderActions(
      <VlogMontagePreviewContext.Provider value={read}>
        <VlogMontageEditor
          {...props}
          view={status === 'preview' ? { ...props.view, status, cardId: 'test-card' } : props.view}
          onApplied={onApplied}
        />
      </VlogMontagePreviewContext.Provider>,
    );
  }
  const initial = draw();
  expect(initial.html).not.toContain('/private/source');
  expect(read.mock.lastCall?.[0].clips).toHaveLength(12);
  expect(read.mock.lastCall?.[0]).toMatchObject({
    includeTransitionSfx: true,
    letterbox: { filmStock: 'KODAK 5207 · 24FPS' },
  });
  expect(read.mock.lastCall?.[0].letterbox).not.toHaveProperty('caption');
  expect(() => initial.click('生成 Vlog 粗剪')).toThrow();
  initial.click('全选');
  draw();
  expect(read.mock.lastCall?.[0].clips).toHaveLength(13);
  draw().click('清空');
  const empty = draw();
  expect(empty.html).toContain('请选择镜头');
  expect(() => empty.click('生成 Vlog 粗剪')).toThrow();
  empty.click('镜头1');
  draw().click('镜头2');
  draw().click('上移 镜头2');
  draw();
  expect(read.mock.lastCall?.[0].clips.map((c) => c.assetId)).toEqual(['镜头2', '镜头1']);
  draw().click('下移 镜头2');
  draw();
  const choose = (label: string, value: string) => {
    const control = selects.mock.calls.find(([p]) => p['aria-label'] === label)?.[0];
    expect(control?.options.some((o) => o.value === value)).toBe(true);
    control?.onChange?.(value);
    draw();
  };
  expect(
    selects.mock.calls.find(([p]) => p['aria-label'] === '底乐')?.[0].options.map((o) => o.label),
  ).not.toContain('bgm-coastal_breeze.wav');
  choose('镜头2 装饰', 'cameraRec');
  expect(read.mock.lastCall?.[0].clips[1]).toHaveProperty('cameraRec');
  choose('镜头2 装饰', 'polaroidNote');
  const field = fields.mock.calls.find(([p]) => p['aria-label'] === '镜头2 装饰文字')?.[0];
  if (!field?.onChange) throw Error('缺少装饰文字输入框');
  Reflect.apply(field.onChange, undefined, [{ target: { value: '  海岸  ' } }]);
  draw();
  expect(read.mock.lastCall?.[0].clips[1]).toMatchObject({ polaroidNote: { title: '海岸' } });
  choose('镜头2 装饰', 'chapterCard');
  expect(read.mock.lastCall?.[0].clips[1]).toMatchObject({
    chapterCard: { chapter: 'PART 02', title: '海岸' },
  });
  choose('镜头2 装饰', 'none');
  expect(read.mock.lastCall?.[0].clips[1]).toEqual({ assetId: '镜头2' });
  choose('镜头2 装饰', 'locationStamp');
  switches.mock.calls.find(([p]) => p['aria-label'] === '转场微音效')?.[0].onChange(false);
  choose('底乐', 'sunset_lofi');
  choose('底乐', 'none');
  choose('底乐', 'asset:原声');
  choose('节奏', 'highlight_fast');
  choose('电影调色', 'none');
  choose('转场风格', 'clean');
  switches.mock.calls.find(([p]) => p['aria-label'] === '宽银幕电影黑边')?.[0].onChange(false);
  expect(draw().html).not.toContain('底部心情短句');
  await Promise.resolve();
  late.resolve({ ...preview, totalDurationTicks: 60 });
  await Promise.resolve();
  const ready = draw();
  expect(ready.html).toContain('预计 24.0s');
  expect(() => draw('preview').click('生成 Vlog 粗剪')).toThrow();
  const finish = deferred<boolean>();
  props.send.mockReturnValueOnce(finish.promise);
  ready.click('生成 Vlog 粗剪');
  const request = props.send.mock.lastCall?.[0];
  expect(DesktopRequestSchema.parse(request)).toMatchObject({
    type: 'apply_vlog_montage',
    clips: [{ assetId: '镜头1' }, { assetId: '镜头2', locationStamp: { location: '海岸' } }],
    bgmAssetId: '原声',
    pace: 'highlight_fast',
    colorGrade: null,
    transitionStyle: 'clean',
    gentleMotion: true,
    includeTransitionSfx: false,
    includeOceanAmbience: true,
  });
  expect(request).not.toHaveProperty('letterbox');
  expect(request).not.toHaveProperty('bgmPresetId');
  expect(() => draw().click('正在生成粗剪…')).toThrow();
  finish.resolve(false);
  await Promise.resolve();
  expect(onApplied).not.toHaveBeenCalled();
  props.send.mockResolvedValueOnce(true);
  draw().click('生成 Vlog 粗剪');
  await Promise.resolve();
  expect(onApplied).toHaveBeenCalledOnce();
});
