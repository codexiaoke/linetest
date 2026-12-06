import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import { WorkbenchPage } from '../WorkbenchPage';
import { Dialog, ErrorContext } from '../../../shared/ui';

function markup(status: 'base' | 'preview') {
  const snapshot = fixture(status);
  if (snapshot.view.status === 'empty') throw Error('缺少作品');
  return renderToStaticMarkup(
    <WorkbenchPage
      view={snapshot.view}
      snapshot={snapshot}
      session={{ position: { frame: 0, prompterOpen: false }, update: () => {} }}
      send={async () => true}
      report={(e) => {
        throw e;
      }}
      openSettings={() => {}}
    />,
  );
}
it('模态操作失败后，错误条与关闭按钮都位于可交互的对话框内', () => {
  const html = renderToStaticMarkup(
    <ErrorContext.Provider value={{ message: '导出编码器尚未接通', dismiss: () => {} }}>
      <Dialog title="导出 MP4" close={() => {}}>
        开始导出
      </Dialog>
    </ErrorContext.Provider>,
  );
  expect(html).toMatch(
    /<section role="dialog" aria-modal="true"[^>]*>[\s\S]*role="alert"[\s\S]*导出编码器尚未接通[\s\S]*关闭错误提示[\s\S]*<\/section>/,
  );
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
  expect(html).toContain('aria-label="更多"');
  expect(html).not.toContain('aria-label="片段操作"');
  expect(html).not.toContain('ticks/s');
  expect(html.match(/data-track="/g)).toHaveLength(5);
  expect(html).toMatch(/<iframe[^>]+data-scene-canvas=""[^>]+sandbox=""/);
  const blocked = html.match(/<article[^>]+data-status="blocked_by_lock"[\s\S]*?<\/article>/)?.[0];
  expect(blocked).toMatch(/<button[^>]*disabled=""[^>]*>接受<\/button>/);
  expect(html.includes('正在试看修改卡')).toBe(status === 'preview');
});
