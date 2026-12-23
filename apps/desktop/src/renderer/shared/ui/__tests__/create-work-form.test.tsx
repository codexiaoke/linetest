import { isValidElement, type ComponentProps, type ReactElement } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { Send } from '../../model';
import * as React from 'react';
import type { LibraryGuide } from '@linetest/contracts';
import { CreateWorkForm, deriveWorkTitle } from '..';
import { GuideGallery } from '../guides/GuideGallery';
import { GuidePanel } from '../guides/GuidePanel';

vi.mock('react', { spy: true });
vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => vi.restoreAllMocks());

const title = '青岛三日游 Vlog';
const formDetached = expect.any(AbortSignal);
const create = {
  type: 'create_work',
  title,
  titleSource: 'user',
  aspectRatio: '16:9',
  useDefaultLibrary: true,
};
const text = '  海边的镜头放开头。\n配轻快的音乐。  ';

function selectGuide(guide: LibraryGuide, aspect?: '16:9' | '9:16') {
  // 静态渲染回放新建表单内已选的模板 ID，不给正式入口添加预设模板。
  for (const value of [false, '', { directory: '', pickManually: false }, aspect, guide.id]) {
    vi.mocked(React.useState).mockImplementationOnce(() => [value, vi.fn()]);
  }
}

function submit(
  prompt: string,
  send: Send,
  done: () => void,
  { customTitle = title, guide }: { customTitle?: string; guide?: LibraryGuide } = {},
) {
  if (guide) selectGuide(guide);
  const factory = vi.mocked(jsxDEV).mockClear();
  renderToStaticMarkup(<CreateWorkForm send={send} done={done} guides={guide ? [guide] : []} />);
  const form = factory.mock.results
    .map(({ value }) => value)
    .find(
      (candidate): candidate is ReactElement<ComponentProps<'form'>> =>
        isValidElement(candidate) && candidate.type === 'form',
    );
  if (!form?.props.onSubmit) throw Error('缺少新建作品表单');
  const fields = new FormData();
  fields.set('title', customTitle);
  fields.set('prompt', prompt);
  vi.spyOn(globalThis, 'FormData').mockImplementation(function () {
    return fields;
  });
  return Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
}

it('默认不使用模板，标题、想法与自定义保存目录均为可选', () => {
  const html = renderToStaticMarkup(<CreateWorkForm send={vi.fn<Send>()} />);
  expect(html).toContain('aria-label="想做什么样的视频？"');
  expect(html.indexOf('name="prompt"')).toBeLessThan(html.indexOf('作品名称'));
  expect(html).toMatch(/<textarea[^>]*autoFocus/i);
  expect(html).toContain('更多设置');
  expect(html).toContain('placeholder="想做什么样的视频？比如，把海边的素材剪成 30 秒旅行短片。"');
  expect(html).toContain('作品名称');
  expect(html).toContain('创作模板，不使用');
  expect(html).toContain('默认作品库');
  expect(html).toContain('指定的文件夹为空或不存在时直接使用，已有内容时会按作品名新建子文件夹。');
  expect(html).toContain('空白创建');
  expect(html).not.toMatch(/<textarea[^>]*required/);
  expect(html).not.toMatch(/name="title"[^>]*required/);
});

it('不填标题时从创作要求自动推导作品名，并写入默认作品库', async () => {
  const send = vi.fn<Send>().mockResolvedValue(true);
  const done = vi.fn();
  await submit('云南三日游海边 Vlog', send, done, { customTitle: '' });
  expect(send.mock.calls[0]?.[0]).toEqual({
    type: 'create_work',
    title: '云南三日游海边 Vlog',
    titleSource: 'prompt',
    aspectRatio: '16:9',
    useDefaultLibrary: true,
  });
  expect(send.mock.calls[0]?.[1]).toEqual({ initialPrompt: '云南三日游海边 Vlog', formDetached });
  expect(send).toHaveBeenCalledOnce();
  expect(done).toHaveBeenCalledOnce();
});

it.each(['', '  \n '])('未填写创作要求时只创建作品（%j）', async (prompt) => {
  const send = vi.fn<Send>().mockResolvedValue(true);
  const done = vi.fn();
  await submit(prompt, send, done);
  expect(send).toHaveBeenCalledExactlyOnceWith(create);
  expect(done).toHaveBeenCalledOnce();
});

it.each([true, false])('首句只随新建意图交给工作台，创建成功才关闭表单（%s）', async (created) => {
  const done = vi.fn();
  const send = vi.fn<Send>().mockResolvedValueOnce(created);
  const submitted = submit(text, send, done);
  expect(send).toHaveBeenCalledExactlyOnceWith(create, { initialPrompt: text, formDetached });
  expect(done).not.toHaveBeenCalled();
  await submitted;
  expect(send).toHaveBeenCalledOnce();
  expect(done).toHaveBeenCalledTimes(created ? 1 : 0);
});

it('新建取消后，切换作品导致表单卸载时通知工作台保留原文', async () => {
  let unmount: () => void = () => {};
  vi.mocked(React.useEffect).mockImplementationOnce((setup) => {
    const release = setup();
    if (release) unmount = release;
  });
  const send = vi.fn<Send>().mockResolvedValue(false);
  await submit(text, send, vi.fn());
  const signal = send.mock.calls[0]?.[1]?.formDetached;
  expect(signal?.aborted).toBe(false);
  unmount();
  expect(signal?.aborted).toBe(true);
});

it('新建只提交模板 ID，首句独立发送，模板里的竖屏建议不改用户画幅', async () => {
  const send = vi.fn<Send>().mockResolvedValue(true);
  const guide = { id: 'my-guide', name: '旅行', description: '风光', body: '竖屏剪辑' };
  await submit('只参考运镜', send, vi.fn(), { guide });
  expect(send.mock.calls).toEqual([
    [
      { ...create, guideId: guide.id },
      { initialPrompt: '只参考运镜', formDetached },
    ],
  ]);
});

it('用模板给活动做海报时，以活动名称取名，首句完整交给导演', async () => {
  const send = vi.fn<Send>().mockResolvedValue(true);
  const guide = { id: 'poster', name: '网点海报', description: '海报', body: '蓝白套印。' };
  const text = '给我们周末的陶艺市集做张六秒的动态海报吧，配点轻快的音乐，做好帮我导出。';
  await submit(text, send, vi.fn(), { guide, customTitle: '' });
  expect(send.mock.calls).toEqual([
    [
      { ...create, guideId: guide.id, title: '周末的陶艺市集', titleSource: 'prompt' },
      { initialPrompt: text, formDetached },
    ],
  ]);
});

it.each([
  ['  自定义的长标题  ', '写一条《短片》', '自定义的长标题', 'user'],
  ['', '帮我做一个《海边的周末》，配轻快的音乐', '海边的周末', 'user'],
  ['', '创作一个以「协和逐日」为主题的电影级短片', '协和逐日', 'prompt'],
  ['', '主题「日出」，片名《晨光》', '日出', 'prompt'],
  ['', '做一个云南旅行短片，节奏放慢', '云南旅行短片', 'prompt'],
  ['', '请帮我们做张毕业海报', '毕业海报', 'prompt'],
  ['', '做个视频，讲天文', '视频', 'prompt'],
  ['', '《  》', '未命名作品', 'prompt'],
  ['', '  ', '未命名作品', 'prompt'],
])(
  '从手填名称 %j 和首句 %j 取名，只有手填和实际采用的书名号片名归用户',
  (name, prompt, title, titleSource) => {
    expect(deriveWorkTitle(name, prompt)).toEqual({ title, titleSource });
  },
);

it('新建在同一层弹窗内选模板，选中和移除只影响当前草稿', () => {
  const guide = {
    id: 'slow',
    name: '周末慢镜头',
    description: '保留环境声',
    body: '多用缓慢推进的镜头。',
  };
  selectGuide(guide);
  vi.mocked(React.useState).mockImplementationOnce(() => ['gallery', vi.fn()]);
  const html = renderToStaticMarkup(<CreateWorkForm send={vi.fn<Send>()} guides={[guide]} />);
  expect(html.match(/role="dialog"/g)).toHaveLength(1);
  expect(html).not.toContain('popover="manual"');
  expect(html).toContain('查看模板 周末慢镜头，当前使用');
  expect(html).toContain('移除模板');
  expect(html).toContain('新建模板');
  expect(html).toContain(guide.body);
});

it('画廊不伪造内容，保留作品独有的版本，超过十二个才展示搜索框', () => {
  const guide = {
    id: 'slow',
    name: '周末慢镜头',
    description: '保留环境声',
    body: '多用缓慢推进的镜头。',
  };
  const gallery = (count: number) =>
    renderToStaticMarkup(
      <GuideGallery
        guides={Array.from({ length: count }, (_, i) => ({ ...guide, id: 'my-' + i }))}
        active={guide}
        open={vi.fn()}
        clear={vi.fn()}
      />,
    );
  expect(gallery(0)).toContain('此作品使用的版本');
  expect(gallery(0)).not.toContain('查看模板 ');
  expect(gallery(12)).not.toContain('搜索模板');
  expect(gallery(13)).toContain('搜索模板');
});

it('模板编辑从起点页或详情进入，三个入口分别说明保存后的去向', () => {
  const copy = { id: 'guide', name: '慢镜头', description: '旅行', body: '慢慢推近。' };
  const render = (origin: 'center' | 'creation' | 'work', start = false) =>
    renderToStaticMarkup(
      <GuidePanel
        panel={start ? 'new' : { copy }}
        guides={[]}
        show={vi.fn()}
        send={vi.fn<Send>()}
        choose={vi.fn()}
        back={vi.fn()}
        origin={origin}
      />,
    );
  expect(render('center', true)).toContain('空白模板');
  const creation = render('creation');
  expect(creation).not.toContain('role="dialog"');
  expect(creation).toContain('保存并选用');
  expect(creation).toContain('上一步');
  expect(creation).toContain('写作提示');
  expect(creation).not.toContain('仅保存');
  expect(render('center')).toContain('保存到我的模板');
  expect(render('center')).toContain('保存并新建作品');
  expect(render('work')).toContain('仅保存');
  expect(render('work')).toContain('保存并用于此作品');
});

it('内置模板可选用或另存副本，个人模板仍可编辑和删除', () => {
  const guide = {
    id: 'travel',
    name: '山河',
    description: '旅行',
    body: '保留鸟鸣。',
    previewRevision: 12,
  };
  const detail = (builtin: boolean) =>
    renderToStaticMarkup(
      <GuidePanel
        panel={{ detail: { ...guide, ...(builtin && { builtin: true as const }) } }}
        guides={[]}
        show={vi.fn()}
        send={vi.fn<Send>()}
        choose={vi.fn()}
        back={vi.fn()}
      />,
    );
  expect(detail(true)).toContain('使用模板');
  expect(detail(true)).toContain('以此为底做模板');
  expect(detail(true)).not.toContain('从模板库删除');
  expect(detail(false)).toContain('更多模板操作');
  expect(detail(false)).toContain('编辑模板');
});

it('从竖版样片开始默认选竖屏，手动指定横屏时不被模板覆盖', () => {
  const guide: LibraryGuide = {
    id: 'poster',
    name: '海报',
    description: '音乐会',
    body: '大字',
    design: { componentId: 'html_halftone_poster', styleKitId: 'style_riso', aspectRatio: '9:16' },
  };
  const render = () =>
    renderToStaticMarkup(
      <CreateWorkForm send={vi.fn<Send>()} guides={[guide]} initialGuideId={guide.id} />,
    );
  expect(render()).toMatch(/<button[^>]*aria-pressed="true"[^>]*>[^<]*<span[^>]*><\/span>竖屏/);
  selectGuide(guide, '16:9');
  expect(render()).toMatch(/<button[^>]*aria-pressed="true"[^>]*>[^<]*<span[^>]*><\/span>横屏/);
});

it('模板选题只预填可编辑首句，确认前不创建作品或发送消息', () => {
  const send = vi.fn<Send>();
  const html = renderToStaticMarkup(<CreateWorkForm send={send} initialPrompt="找数字 13" />);
  expect(html).toMatch(/<textarea[^>]*>找数字 13<\/textarea>/);
  expect(html).toContain('开始创作');
  expect(send).not.toHaveBeenCalled();
});
