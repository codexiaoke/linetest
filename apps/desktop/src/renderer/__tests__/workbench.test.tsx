import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { evalFrame, prepareWorkScenes, renderFrameToHtml } from '@linetest/scene-runtime';
import { Workbench, WorkbenchRoot } from '../Workbench';
import { Dialog, ErrorContext } from '../Controls';
import { AgentPanel } from '../AgentPanel';
import { customAgentRequest } from '../AgentSelect';
import { sceneDocument, frameImage } from '../scene-preview';
import { viewport } from '../workbench-model';
import { fixture } from './fixture';
const send = async () => true;
function markup(status: 'empty' | 'base' | 'preview', theme: 'dark' | 'light' = 'dark') {
  const snapshot = fixture(status, theme);
  return renderToStaticMarkup(
    <WorkbenchRoot snapshot={snapshot}>
      <Workbench
        snapshot={snapshot}
        send={send}
        report={(e) => {
          throw e;
        }}
      />
    </WorkbenchRoot>,
  );
}
describe('从只读快照渲染剪辑台', () => {
  it('智能体通道展示宿主的完整启动配置，同 ID 的自定义命令仍单独标记', () => {
    const base = fixture('base');
    for (const [preferredAgent, value] of [
      [null, 'auto'],
      [{ id: 'pi', command: 'pi-acp', args: [] }, 'pi'],
      [{ id: 'pi', command: '/local/custom', args: [] }, 'current'],
      [{ id: 'codex', command: 'codex-acp', args: ['--test'] }, 'current'],
    ] as const) {
      const html = renderToStaticMarkup(
        <AgentPanel
          snapshot={{ ...base, preferredAgent }}
          send={send}
          clip={undefined}
          selection={undefined}
          clearSelection={() => {}}
          frame={0}
        />,
      );
      expect(html).toContain('aria-label="智能体通道"');
      expect(html).toContain('value="' + value + '" selected=""');
      for (const label of [
        '自动探测',
        'Codex ACP (codex-acp)',
        'Pi ACP (pi-acp)',
        'Claude ACP',
        'OpenCode ACP',
        'Gemini ACP',
        '自定义命令…',
      ])
        expect(html).toContain(label);
    }
    const form = new FormData();
    form.set('id', ' local ');
    form.set('command', '/custom bin/adapter.mjs');
    form.set('args', '--file\n/a b');
    expect(customAgentRequest(form)).toEqual({
      type: 'set_preferred_agent',
      preferredAgent: {
        id: 'local',
        command: '/custom bin/adapter.mjs',
        args: ['--file', '/a b'],
      },
    });
  });
  it('模态操作失败后，错误条与关闭按钮都位于可交互的对话框内', () => {
    const html = renderToStaticMarkup(
      <ErrorContext.Provider value={{ message: '导出编码器尚未接通', dismiss: () => {} }}>
        <Dialog title="导出 MP4" close={() => {}}>
          开始导出
        </Dialog>
      </ErrorContext.Provider>,
    );
    expect(html).toMatch(
      /<dialog[\s\S]*role="alert"[\s\S]*导出编码器尚未接通[\s\S]*关闭错误提示[\s\S]*<\/dialog>/,
    );
  });
  it('空态提供目录、标题、画幅和打开入口', () => {
    const html = markup('empty');
    for (const text of [
      '打开已有作品目录',
      '新建作品',
      'name="directory"',
      'name="title"',
      '9:16',
      '智能体',
    ])
      expect(html).toContain(text);
    expect(html).not.toContain('data-scene-canvas');
  });
  it.each(['base', 'preview'] as const)('%s 状态展示三栏、五轨与所有内联交互', (status) => {
    const html = markup(status);
    for (const label of [
      '资源与大纲',
      '成片预览',
      '多轨语义时间轴',
      'ACP 智能体',
      '请确认开场修改',
      '思考过程',
      '移动开场',
      '入点',
      '权限确认',
      '允许一次',
      'assets/sample.png',
      '澄清表单',
      '选择讲解方式',
    ])
      expect(html).toContain(label);
    expect(html.match(/data-track="/g)).toHaveLength(5);
    expect(html).toMatch(/<iframe[^>]+data-scene-canvas=""[^>]+sandbox=""/);
    const blocked = html.match(
      /<article[^>]+data-status="blocked_by_lock"[\s\S]*?<\/article>/,
    )?.[0];
    expect(blocked).toMatch(/<button[^>]*disabled=""[^>]*>接受<\/button>/);
    expect(html.includes('正在试看修改卡')).toBe(status === 'preview');
  });
  it('选中片段时显示候选、代码行范围、元素锁与画布上下文', () => {
    const snapshot = fixture('base');
    if (snapshot.view.status === 'empty') throw Error();
    const html = renderToStaticMarkup(
      <AgentPanel
        snapshot={snapshot}
        send={send}
        clip={snapshot.view.work.tracks[0]?.clips[0]}
        frame={10}
        selection={{
          frameIndex: 10,
          aspectRatio: '16:9',
          clipId: 'intro',
          elementId: 'intro-object',
        }}
        clearSelection={() => {}}
      />,
    );
    for (const text of [
      '选中片段快捷条',
      '锁定片段',
      '候选 B',
      '解锁元素',
      'demo.ts',
      'L2–4',
      '移除画布上下文',
    ])
      expect(html).toContain(text);
  });
  it('工作台切换主题时，成片文档逐字节一致', async () => {
    const docs: string[] = [];
    for (const theme of ['dark', 'light'] as const) {
      const snapshot = fixture('base', theme),
        view = snapshot.view;
      if (view.status === 'empty') throw Error();
      expect(markup('base', theme)).toMatch(
        new RegExp('id="workbench"[^>]*data-theme="' + theme + '"'),
      );
      const scene = await prepareWorkScenes(view.work, view.timeline);
      const svg = renderFrameToHtml(evalFrame(scene, 1, viewport(view.work.aspectRatio)));
      expect(await frameImage(svg, viewport(view.work.aspectRatio))).toBeUndefined();
      docs.push(sceneDocument(svg));
    }
    expect(docs[0]).toBe(docs[1]);
    expect(docs[0]).toContain('data-clip-id="intro"');
    expect(docs[0]).not.toMatch(/--ui-|theme-tokens|data-theme/);
  });
});
