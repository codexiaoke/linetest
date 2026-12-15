import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  BUILTIN_HTML_TEMPLATE_METAS,
  BUILTIN_STYLE_KITS,
  DesktopRequestSchema,
  TemplateCatalogSnapshotSchema,
} from '@linetest/contracts';
import * as ui from '../../../shared/ui';
import { TemplateGallerySection } from '../tabs/TemplateGallerySection';
import { StyleKitsSection } from '../tabs/StyleKitsSection';
import { TemplatePackToolbar } from '../templates/TemplatePackToolbar';
import { ExportPackDialog } from '../templates/ExportPackDialog';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react/jsx-dev-runtime', { spy: true });
vi.mock('react', { spy: true });
afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.restoreAllMocks();
});

const personal = { source: 'user', id: 'personal' };
const templates = TemplateCatalogSnapshotSchema.parse({
  components: [
    BUILTIN_HTML_TEMPLATE_METAS[0],
    { ...BUILTIN_HTML_TEMPLATE_METAS[0], ...personal, name: '圆形标题' },
  ],
  styleKits: [BUILTIN_STYLE_KITS[0], { ...BUILTIN_STYLE_KITS[0], ...personal, name: '低饱和' }],
  blueprints: [
    {
      ...personal,
      version: '1.0.0',
      name: '旅程',
      license: 'MIT',
      tags: [],
      tagline: '游记',
      description: '海边',
      genre: 'vlog',
      defaultAspectRatio: '16:9',
      supportedAspectRatios: ['16:9'],
      defaultStyleKitId: 'personal',
      recommendedComponentIds: ['personal'],
      beats: [{ role: 'hook', label: '开场', targetSeconds: 2, note: '日出' }],
      directorNotes: '远景',
      examplePrompt: '开场',
    },
  ],
});

it('空目录也能导入，只在主画廊展示状态栏，暂无个人模板时不能导出', () => {
  const props = resourceProps();
  props.send.mockResolvedValue(true);
  const main = renderActions(<TemplateGallerySection {...props} templateNotice="已导入旅程" />);
  expect(main.html).toMatch(/role="status"[^>]*>已导入旅程/);
  expect(main.html).toContain('先保存个人模板后再导出');
  expect(() => main.click('导出 .ltpack')).toThrow('无法点击');
  main.click('导入 .ltpack');
  expect(props.send).toHaveBeenCalledExactlyOnceWith({ type: 'import_template_pack' });
  expect(renderActions(<TemplateGallerySection {...props} advanced />).html).not.toContain(
    '.ltpack',
  );
});

it('仅有个人配方也可以导出，按类型区分同名标识，取消勾选后仅提交剩余项', async () => {
  const { send } = resourceProps();
  send.mockResolvedValue(true);
  const open = vi.fn(),
    close = vi.fn();
  vi.mocked(React.useState).mockImplementationOnce(() => [false, open]);
  renderActions(
    <TemplatePackToolbar templates={{ ...templates, components: [], styleKits: [] }} send={send} />,
  ).click('导出 .ltpack');
  expect(open).toHaveBeenCalledWith(true);
  let excluded: string[] = [];
  function draw() {
    vi.mocked(React.useState).mockImplementationOnce(() => [
      excluded,
      (update: unknown) => {
        if (typeof update === 'function') excluded = update(excluded);
      },
    ]);
    const checkboxes = vi.spyOn(ui, 'Checkbox');
    const dialog = renderActions(
      <ExportPackDialog templates={templates} send={send} close={close} />,
    );
    const actions = checkboxes.mock.calls.map(([props]) => props);
    checkboxes.mockRestore();
    return { ...dialog, actions };
  }
  const all = draw();
  expect(all.actions.map((p) => p.label)).toEqual(['圆形标题', '低饱和', '旅程']);
  expect(all.html.match(/aria-checked="true"/g)).toHaveLength(3);
  expect(all.html).toContain('value="1.0.0"');
  const fields = new FormData();
  fields.set('name', '  假期  ');
  fields.set('version', '1.0.0');
  fields.set('author', '小可');
  fields.set('description', '旅途片头');
  all.actions.forEach((p) => p.onChange?.(false));
  const empty = draw();
  expect(empty.html).toContain('请至少选择一项个人模板');
  await empty.submit('导出模板包', fields);
  expect(send).not.toHaveBeenCalled();
  empty.actions[0]?.onChange?.(true);
  empty.actions[2]?.onChange?.(true);
  await draw().submit('导出模板包', fields);
  expect(send).toHaveBeenCalledExactlyOnceWith(
    DesktopRequestSchema.parse({
      type: 'export_template_pack',
      name: '假期',
      version: '1.0.0',
      author: '小可',
      description: '旅途片头',
      componentIds: ['personal'],
      styleKitIds: [],
      blueprintIds: ['personal'],
    }),
  );
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  ['component', '圆形标题'],
  ['style_kit', '低饱和'],
] as const)('%s 只允许二次确认删除个人项', (kind, name) => {
  const { send } = resourceProps();
  send.mockResolvedValue(true);
  const page =
    kind === 'component' ? (
      <TemplateGallerySection templates={templates} send={send} />
    ) : (
      <StyleKitsSection templates={templates} send={send} />
    );
  let confirm = false;
  function draw() {
    if (kind === 'component') {
      for (const value of [false, false, ''])
        vi.mocked(React.useState).mockImplementationOnce(() => [value, vi.fn()]);
    } else vi.mocked(React.useState).mockImplementationOnce(() => [true, vi.fn()]);
    vi.mocked(React.useState).mockImplementationOnce(() => [
      confirm,
      (value: unknown) => {
        confirm = value === true;
      },
    ]);
    return renderActions(page);
  }
  const first = draw();
  expect(first.html.match(/aria-label="删除 /g)).toHaveLength(1);
  if (kind === 'style_kit') expect(first.html).toContain('我的');
  first.click('删除 ' + name);
  draw().click('取消');
  expect(send).not.toHaveBeenCalled();
  draw().click('删除 ' + name);
  draw().click('确认删除 ' + name);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'delete_user_template',
    kind,
    id: 'personal',
  });
});
