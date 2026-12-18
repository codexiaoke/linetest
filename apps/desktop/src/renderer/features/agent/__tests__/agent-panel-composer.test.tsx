import { BUILTIN_STYLE_KITS, TemplateCatalogSnapshotSchema } from '@linetest/contracts';
import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { Send } from '../../../shared/model';
import { captureFixture, fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import * as popup from '../../../shared/ui/usePopup';
import editorCss from '../composer/InlineSkillInput.module.css#source?raw';
import { AgentPanel } from '../AgentPanel';
import { DirectorStart } from '../composer/DirectorActions';
import {
  DIRECTOR_STYLE_PRESETS,
  displayDirectorPrompt,
  formatDirectorPrompt,
  getDirectorSuggestions,
  PACKAGE_CAPTURE_PROMPT,
} from '../composer/director-presets';
import { syncExternalDraftToDom } from '../composer/inline-skill-dom';
import { InlineSkillInput } from '../composer/InlineSkillInput';
import { useDirectorComposer } from '../composer/useDirectorComposer';
import { emptyDirector, renderDirector } from './agent-panel-harness';

vi.mock('react', { spy: true });
vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.mocked(React.useLayoutEffect).mockReset();
  vi.mocked(jsxDEV).mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('空作品首次聚焦，六种题材只填词并聚焦，不发送', () => {
  const snapshot = emptyDirector();
  const setDraft = vi.fn();
  const sender = vi.fn<Send>();
  vi.mocked(React.useState).mockImplementationOnce(() => ['', setDraft]);
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderDirector(snapshot, sender);
  expect(html).toContain('会说话，就会做视频');
  expect(html.replace(/<[^>]+>/g, '')).toContain(
    '说说你想做什么，或直接把视频、照片拖进下方输入框。',
  );
  expect(html).toMatch(/旅行 Vlog.*口播精剪.*软件演示.*知识讲解.*更多/);
  expect(html).not.toMatch(/产品介绍|竖屏短视频|逐卡审阅|成片风格/);
  expect(html).not.toContain('风格：');
  expect(html).toContain('aria-label="智能体通道"');
  expect(html).toContain('按住说话');
  for (const { label } of DIRECTOR_STYLE_PRESETS) expect(html).not.toContain(label);
  expect(html).not.toContain('下一步建议');
  const inputEl = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof InlineSkillInput>> =>
        React.isValidElement(item) && item.type === InlineSkillInput,
    );
  const input = inputEl?.props;
  expect(input?.autoFocus).toBe(true);
  const focus = vi.fn();
  if (!input?.ref || typeof input.ref === 'function') throw Error('缺少输入框');
  Object.assign(input.ref, { current: { focus } });
  const start = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof DirectorStart>> =>
        React.isValidElement(item) && item.type === DirectorStart,
    );
  if (!start) throw Error('缺少起手面板');
  const setExpanded = vi.fn();
  vi.mocked(React.useState).mockImplementationOnce(() => [false, setExpanded]);
  buttons.mockClear();
  renderToStaticMarkup(start);
  const more = buttons.mock.calls.find(
    ([{ children }]) => Array.isArray(children) && children.includes('更多'),
  )?.[0];
  if (!more?.onClick) throw Error('缺少更多题材');
  Reflect.apply(more.onClick, undefined, []);
  expect(setExpanded).toHaveBeenCalledWith(true);
  vi.mocked(React.useState).mockImplementationOnce(() => [true, setExpanded]);
  buttons.mockClear();
  const expanded = renderToStaticMarkup(start);
  expect(expanded).toMatch(/知识讲解.*产品介绍.*竖屏短视频/);
  expect(expanded).not.toContain('更多');
  for (const [label, prompt] of [
    ['旅行 Vlog', '我想把旅行拍的素材剪成一条 Vlog。'],
    ['口播精剪', '我录了一段口播，帮我剪干净。'],
    ['产品介绍', '我想做一条产品介绍视频。'],
    ['知识讲解', '我想做一条知识讲解视频，主题是：'],
    ['软件演示', '我想演示一个软件怎么用，可以给你截图或录屏。'],
    ['竖屏短视频', '我想做一条竖屏短视频，发到抖音和小红书。'],
  ]) {
    const action = buttons.mock.calls.find(([props]) => props.children === label)?.[0];
    if (!action?.onClick || action.disabled) throw Error('题材不可用');
    Reflect.apply(action.onClick, undefined, []);
    expect(setDraft).toHaveBeenLastCalledWith(prompt);
  }
  expect(focus).toHaveBeenCalledTimes(6);
  expect(sender).not.toHaveBeenCalled();
});

it.each(['agent', 'user'] as const)('空作品有 %s 消息后移除起手引导', (role) => {
  const base = emptyDirector();
  const session = {
    ...base.session,
    messages: [{ id: 'sent', role, items: [{ kind: 'text' as const, text: '已导入录屏' }] }],
  };
  const { asset } = captureFixture();
  for (const assets of [[], [asset]]) {
    const html = renderDirector({
      ...base,
      session,
      view: { ...base.view, work: { ...base.view.work, assets } },
    });
    expect(html).toContain('已导入录屏');
    expect(html).not.toMatch(/会说话，就会做视频|素材已经在素材库里了|口播精剪/);
  }
});

it('对话前导入素材，等待分析完成后显示对应入口', () => {
  const snapshot = emptyDirector();
  const { asset } = captureFixture();
  const imported = {
    ...snapshot,
    agentPermissionMode: 'auto' as const,
    view: { ...snapshot.view, work: { ...snapshot.view.work, assets: [asset] } },
  };
  const html = renderDirector({
    ...imported,
    assetAnalysis: { [asset.id]: { status: 'queued', progress: 0, shotCount: 0, segmentCount: 0 } },
  });
  expect(html).toContain('素材已经在素材库里了，想怎么剪？');
  expect(html).toContain('素材正在分析，好了之后导演能更准确地理解内容。');
  expect(html).not.toContain(PACKAGE_CAPTURE_PROMPT);
  const ready = renderDirector(imported);
  expect(ready).toContain('aria-label="智能体通道"');
  expect(ready).not.toMatch(/自动成片|说说你想做什么/);
  expect(ready).toMatch(/<ul[^>]*><li><button[^>]*>帮我把刚导入的录屏/);
  expect(ready).toContain(PACKAGE_CAPTURE_PROMPT);
  expect(ready).not.toContain('下一步建议');
});

it('非空作品和回合结束后不再常驻展示下一步建议栏', () => {
  const base = fixture('base');
  if (base.view.status !== 'base') throw new Error('缺少作品');
  const { work } = base.view;
  const example = work.tracks[0]?.clips[0];
  if (!example) throw new Error('缺少片段');
  const voiceTake = {
    id: 'tts',
    label: '旁白',
    payload: { kind: 'narration', text: '解释缓存', words: [] },
  } as const;
  const voice = {
    ...example,
    id: 'voice-clip',
    activeTakeId: voiceTake.id,
    takes: [
      { ...voiceTake, payload: { ...voiceTake.payload, words: [] } },
      {
        ...voiceTake,
        id: 'recorded',
        payload: { ...voiceTake.payload, words: [], assetId: 'voice-file' },
      },
    ],
  };
  const tracks = work.tracks.map((t) => (t.kind === 'voice' ? { ...t, clips: [voice] } : t));
  const html = renderDirector({
    ...base,
    view: { ...base.view, work: { ...work, tracks } },
    session: {
      ...base.session,
      messages: [
        { id: 'done', role: 'agent' as const, items: [{ kind: 'text' as const, text: '已完成' }] },
      ],
    },
  });
  expect(html).not.toContain('视频导演');
  expect(html).not.toContain('下一步建议');
  expect(html).not.toContain('风格：');
  expect(getDirectorSuggestions({ ...work, tracks }).map((s) => s.prompt)).toEqual([
    '帮我把还没配音的旁白全部配好语音，让画面节奏跟着声音自动对齐，已配好的和定稿的部分保持不变。',
    '配一段合适的底乐，人声出来时自动压低。',
    '从头到尾检查一遍画面和声音，有问题直接改。',
  ]);
});

it.each(['', '已有草稿'])('图库建议展开侧栏并聚焦，按行填入「%s」，只消费一次', (draft) => {
  const reveal = vi.fn();
  const capture = vi.fn<(value: ReturnType<typeof useDirectorComposer>) => void>();
  function Probe() {
    capture(useDirectorComposer(reveal));
    return null;
  }
  renderToStaticMarkup(<Probe />);
  const composer = capture.mock.calls[0]?.[0];
  if (!composer) throw Error('缺少草稿');
  composer.api.suggest('用「数据图表」');
  expect(reveal).toHaveBeenCalledOnce();
  const setDraft = vi.fn<React.Dispatch<unknown>>();
  vi.mocked(React.useState).mockImplementationOnce(() => [draft, setDraft]);
  const sender = vi.fn<Send>();
  const effects: React.EffectCallback[] = [];
  vi.mocked(React.useLayoutEffect).mockImplementationOnce((effect) => {
    effects.push(effect);
  });
  renderToStaticMarkup(
    <AgentPanel
      composer={{ ...composer, focusRequest: 1 }}
      snapshot={emptyDirector()}
      send={sender}
      selection={undefined}
      clearSelection={vi.fn()}
      frame={0}
    />,
  );
  const ref = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof InlineSkillInput>> =>
        React.isValidElement(item) && item.type === InlineSkillInput,
    )?.props.ref;
  if (!ref || typeof ref === 'function') throw Error('缺少输入框');
  const focus = vi.fn();
  Object.assign(ref, { current: { focus } });
  for (const effect of effects) {
    effect();
    effect();
  }
  expect(setDraft).toHaveBeenCalledOnce();
  const update = setDraft.mock.calls[0]?.[0];
  if (typeof update !== 'function') throw Error('缺少草稿更新');
  expect(update(draft)).toBe(draft ? '已有草稿\n用「数据图表」' : '用「数据图表」');
  expect(focus).toHaveBeenCalledOnce();
  expect(composer.takeSuggestions()).toBe('');
  expect(sender).not.toHaveBeenCalled();
});

it('结构化风格只附在发送文本前，会话中显示风格名与原文，输入框仍是空草稿', () => {
  const base = fixture('base');
  const draft = '讲清楚队列如何削峰';
  const style = DIRECTOR_STYLE_PRESETS[0];
  const prompt = formatDirectorPrompt(draft, style);
  const [prefix, request] = prompt.split('\n\n');
  expect(JSON.parse(prefix?.replace('[成片风格] ', '') ?? '{}')).toEqual(style);
  expect(request).toBe(draft);
  expect(formatDirectorPrompt(draft)).toBe(draft);
  expect(formatDirectorPrompt('  ', style)).toBe('');
  expect(
    displayDirectorPrompt(
      '[成片风格] {"label":"工程蓝图拆解","visualThemePreset":"blueprint","bgmPreset":"tech_pulse","direction":"用代码与架构原语拆解讲解步骤"}\n\n旧消息',
    ),
  ).toBe('风格：工程蓝图拆解\n\n旧消息');

  const html = renderDirector({
    ...base,
    session: {
      ...base.session,
      messages: [{ id: 'user', role: 'user', items: [{ kind: 'text', text: prompt }] }],
    },
  });
  expect(html).toContain('风格：清新旅行 Vlog');
  expect(html).toContain(draft);
  expect(html).not.toContain('coastal_breeze');
  expect(html).toMatch(/role="textbox"[^>]*aria-label="智能体指令"[^>]*><\/div>/);
});

it('录屏包装快捷动作保留草稿和选区，同次绘制只发一次', async () => {
  const base = emptyDirector();
  const { asset } = captureFixture();
  const snapshot = {
    ...base,
    view: { ...base.view, work: { ...base.view.work, assets: [asset] } },
  };
  const draft = '这段草稿还在编辑';
  const selection = {
    frameIndex: 0,
    aspectRatio: '16:9',
    image: { mimeType: 'image/png', data: 'aQ==' },
  } as const;
  const setDraft = vi.fn();
  const setSending = vi.fn();
  const clearSelection = vi.fn();
  const review = vi.fn<Send>().mockResolvedValue(true);
  vi.mocked(React.useState)
    .mockImplementationOnce(() => [draft, setDraft])
    .mockImplementationOnce(() => [false, setSending])
    .mockImplementationOnce(() => [false, vi.fn()]);
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderToStaticMarkup(
    <AgentPanel
      snapshot={snapshot}
      send={review}
      clip={undefined}
      selection={selection}
      clearSelection={clearSelection}
      frame={0}
    />,
  );
  expect(html).toContain(draft);
  expect(html).not.toContain('风格：');
  expect(html).toContain('画布选区截图');
  const action = buttons.mock.calls.find(
    ([{ children }]) =>
      children === PACKAGE_CAPTURE_PROMPT ||
      (Array.isArray(children) && children.includes(PACKAGE_CAPTURE_PROMPT)),
  )?.[0];
  const form = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<'form'>> =>
        React.isValidElement(item) && item.type === 'form',
    );
  if (!action?.onClick || action.disabled || !form?.props.onSubmit)
    throw new Error('缺少可用的发送入口');

  Reflect.apply(action.onClick, undefined, []);
  Reflect.apply(action.onClick, undefined, []);
  expect(review.mock.calls).toEqual([
    [
      {
        type: 'send_prompt',
        text: PACKAGE_CAPTURE_PROMPT,
        references: [{ kind: 'asset', assetId: asset.id }],
      },
    ],
  ]);
  await vi.waitFor(() => expect(setSending).toHaveBeenLastCalledWith(false));
  expect(setDraft).not.toHaveBeenCalled();
  expect(clearSelection).not.toHaveBeenCalled();

  Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
  expect(review).toHaveBeenLastCalledWith({
    type: 'send_prompt',
    text: draft,
    selection,
  });
  await vi.waitFor(() => expect(clearSelection).toHaveBeenCalledOnce());
  expect(setDraft).toHaveBeenCalledWith('');
});

it.each([
  ['拒收', false, '', '  原文  '],
  ['拒收', false, '下一句', '下一句'],
  ['取消', true, '', ''],
  ['回合失败', false, '', ''],
  ['正常结束', true, '下一句', '下一句'],
] as const)(
  '%s 时保留正确草稿，发送后立即清掉选区和引用（返回 %s，新输入「%s」）',
  async (outcome, ok, next, expected) => {
    const base = fixture('base');
    const user = { id: 'old', role: 'user', items: [{ kind: 'text', text: '原文' }] } as const;
    const snapshot = { ...base, session: { ...base.session, messages: [user] } };
    const latestMessages =
      outcome === '回合失败'
        ? [user, { ...user, id: 'new', status: 'failed' }]
        : [
            user,
            { id: 'system', role: 'system', items: [{ kind: 'text', text: '本轮生成失败。' }] },
          ];
    const getSnapshot = vi
      .fn()
      .mockResolvedValue({ ...base, session: { ...base.session, messages: latestMessages } });
    vi.stubGlobal('window', { linetest: { getSnapshot } });
    let draft = '  原文  ';
    const setDraft = vi.fn((update: unknown) => {
      draft = typeof update === 'function' ? update(draft) : update;
    });
    const setSending = vi.fn();
    const clearSelection = vi.fn();
    const selection = { frameIndex: 1, aspectRatio: '16:9' } as const;
    const sent = vi.fn();
    const references = [{ kind: 'asset' as const, assetId: 'asset', label: '素材' }];
    let finish: ((ok: boolean) => void) | undefined;
    const sender = vi.fn<Send>().mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    function WithComposer() {
      const composer = useDirectorComposer(vi.fn());
      vi.mocked(React.useState)
        .mockImplementationOnce(() => [draft, setDraft])
        .mockImplementationOnce(() => [false, setSending]);
      return (
        <AgentPanel
          snapshot={snapshot}
          send={sender}
          selection={selection}
          clearSelection={clearSelection}
          composer={{ ...composer, references, sent }}
          frame={0}
        />
      );
    }
    renderToStaticMarkup(<WithComposer />);
    const form = vi
      .mocked(jsxDEV)
      .mock.results.map(({ value }) => value)
      .find(
        (item): item is React.ReactElement<React.ComponentProps<'form'>> =>
          React.isValidElement(item) && item.type === 'form',
      );
    if (!form?.props.onSubmit) throw Error('缺少发送表单');
    Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
    expect(sender).toHaveBeenCalledExactlyOnceWith({
      type: 'send_prompt',
      text: '原文',
      references,
      selection,
    });
    expect(draft).toBe('');
    expect(sent).toHaveBeenCalledOnce();
    expect(clearSelection).toHaveBeenCalledOnce();
    expect(setSending).toHaveBeenLastCalledWith(true);
    draft = next;
    if (!finish) throw Error('缺少发送回执');
    finish(ok);
    await vi.waitFor(() => expect(setSending).toHaveBeenLastCalledWith(false));
    expect(draft).toBe(expected);
    expect(getSnapshot).toHaveBeenCalledTimes(ok ? 0 : 1);
  },
);

it('工作时可写下一句，Enter 不提交或清空，停止按钮仍可用', () => {
  const base = fixture('base');
  const sender = vi.fn<Send>().mockResolvedValue(true);
  const setDraft = vi.fn();
  vi.mocked(React.useState).mockImplementationOnce(() => ['', setDraft]);
  const buttons = vi.spyOn(ui, 'Button');
  renderToStaticMarkup(
    <AgentPanel
      snapshot={{ ...base, session: { ...base.session, prompting: true } }}
      send={sender}
      selection={undefined}
      clearSelection={vi.fn()}
      frame={0}
    />,
  );
  const props = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof InlineSkillInput>> =>
        React.isValidElement(item) && item.type === InlineSkillInput,
    )?.props;
  expect(props?.disabled).toBe(false);
  expect(props?.placeholder).toBe('导演在工作，可以先写下一句…');
  const stop = buttons.mock.calls.find(([p]) => p['aria-label'] === '停止生成')?.[0];
  if (!props?.onChange || !props.onKeyDown || !stop?.onClick) throw Error();
  Reflect.apply(props.onChange, undefined, [{ text: '下一句', skillIds: [], trigger: null }]);
  const preventDefault = vi.fn();
  Reflect.apply(props.onKeyDown, undefined, [
    {
      key: 'Enter',
      nativeEvent: {},
      preventDefault,
    },
  ]);
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(setDraft).toHaveBeenCalledExactlyOnceWith('下一句');
  expect(sender).not.toHaveBeenCalled();
  Reflect.apply(stop.onClick, undefined, []);
  expect(sender).toHaveBeenCalledExactlyOnceWith({ type: 'cancel_prompt' });
});

it('风格选择器只提供快照中的内置和个人风格，引用进入一次性草稿', () => {
  const templates = TemplateCatalogSnapshotSchema.parse({
    components: [],
    styleKits: [
      ...BUILTIN_STYLE_KITS,
      { ...BUILTIN_STYLE_KITS[0], source: 'user', id: 'personal', name: '我的蓝调' },
    ],
  });
  const reveal = vi.fn();
  const send = vi.fn<Send>();
  const capture = vi.fn<(value: ReturnType<typeof useDirectorComposer>) => void>();
  function Probe() {
    const composer = useDirectorComposer(reveal);
    capture(composer);
    return (
      <AgentPanel
        snapshot={{ ...emptyDirector(), templates }}
        send={send}
        composer={composer}
        selection={undefined}
        clearSelection={vi.fn()}
        frame={0}
      />
    );
  }
  const html = renderToStaticMarkup(<Probe />);
  expect(html).toContain('aria-label="模板与风格"');
  expect(html.indexOf('aria-label="智能体指令"')).toBeLessThan(
    html.indexOf('aria-label="模板与风格"'),
  );
  expect(html).not.toContain('我的蓝调');
  const picker = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof ui.WorkGuidePicker>> =>
        React.isValidElement(item) && item.type === ui.WorkGuidePicker,
    );
  if (!picker) throw new Error('缺少模板与风格菜单');
  vi.spyOn(popup, 'usePopup').mockReturnValue({
    open: true,
    setOpen: vi.fn(),
    trigger: React.createRef<HTMLButtonElement>(),
    panel: React.createRef<HTMLDivElement>(),
  });
  vi.mocked(jsxDEV).mockClear();
  const menu = renderToStaticMarkup(picker);
  expect(menu).toContain('创作模板');
  for (const kit of templates.styleKits) expect(menu).toContain(kit.name);
  const choice = vi
    .mocked(jsxDEV)
    .mock.results.map(({ value }) => value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<typeof ui.Button>> =>
        React.isValidElement<React.ComponentProps<typeof ui.Button>>(item) &&
        item.props.title === templates.styleKits.at(-1)?.tagline &&
        renderToStaticMarkup(item).includes('我的蓝调'),
    );
  if (!choice?.props.onClick) throw new Error('缺少个人风格');
  Reflect.apply(choice.props.onClick, undefined, []);
  expect(reveal).toHaveBeenCalledOnce();
  const composer = capture.mock.calls[0]?.[0];
  expect(composer?.takeSuggestions()).toBe('请使用成片风格包「我的蓝调」（personal）。');
  expect(composer?.takeSuggestions()).toBe('');
  expect(send).not.toHaveBeenCalled();
});

it('外部草稿替换 DOM 后将光标置于提示末尾，不抢走其他控件的焦点', () => {
  const root = { childNodes: [], replaceChildren: vi.fn() };
  const range = { selectNodeContents: vi.fn(), collapse: vi.fn() };
  const selection = { removeAllRanges: vi.fn(), addRange: vi.fn() };
  vi.stubGlobal('window', { getSelection: () => selection });
  vi.stubGlobal('document', {
    createElement: () => root,
    activeElement: root,
    createTextNode: (text: string) => ({ textContent: text }),
    createRange: () => range,
  });
  const editor = document.createElement('div');
  syncExternalDraftToDom(editor, '请使用画件：');
  expect(range.selectNodeContents).toHaveBeenCalledWith(root);
  expect(root.replaceChildren).toHaveBeenCalledBefore(range.collapse);
  expect(range.collapse).toHaveBeenCalledWith(false);
  expect(selection.addRange).toHaveBeenCalledWith(range);
  Object.assign(document, { activeElement: null });
  syncExternalDraftToDom(editor, '新草稿');
  expect(selection.addRange).toHaveBeenCalledOnce();
});

it('指令编辑区的焦点样式优先于工作台通用轮廓，不重复绘制蓝框', () => {
  expect(editorCss).toMatch(/\.editor:focus-visible\s*\{\s*outline:\s*0 none;/);
});
