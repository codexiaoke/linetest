import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VideoToolSchemas } from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import {
  acceptCardRequest,
  callDirector,
  currentWork,
  withMediaWork,
} from '../../__tests__/fixtures/media-fixtures.js';
import {
  createBuiltinTemplateProvider,
  UserTemplateCatalogProvider,
} from '../../domains/templates/index.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { WorkbenchHostController } from '../workbench-controller.js';

const templateId = 'personal_title';
const blueprintId = 'personal_story';
const styleKitId = 'personal_story_style';
const code =
  'export function renderFrame({props}) {return {html:"<div>"+props.title+"</div>",opaqueBackdrop:true}}';
const info = { tagline: '片头', description: '系列开场' };
const saveClip = {
  type: 'save_clip_as_component_template',
  id: templateId,
  name: '片名卡',
  ...info,
};
const saveWork = { type: 'save_work_as_blueprint', id: blueprintId, name: '系列片', ...info };
const exportPack = {
  type: 'export_template_pack',
  name: '团队视觉包',
  componentIds: [templateId],
  blueprintIds: [blueprintId],
  styleKitIds: [styleKitId],
};
const importPack = { type: 'import_template_pack' };
const remove = { type: 'delete_user_template', kind: 'component', id: templateId };
const refresh = { type: 'refresh_template_catalog' };

function mainClip(host: WorkbenchHostController) {
  const clip = currentWork(host).tracks.find((track) => track.kind === 'main')?.clips[0];
  assert(clip);
  return clip;
}

async function captureScene(host: WorkbenchHostController) {
  const { card } = VideoToolSchemas.write_scene.output.parse(
    await callDirector(host, 'write_scene', {
      summary: '制作片名卡',
      label: '片名',
      runtime: 'html',
      fileName: 'opening.ts',
      takeId: 'opening',
      track: 'main',
      title: '片名',
      atSec: 0,
      durationSec: 1,
      code,
      props: { title: '第一集' },
    }),
  );
  await host.dispatch({ type: 'review_card', action: 'preview', cardId: card.cardId });
  await expect(host.dispatch({ ...saveClip, clipId: 'preview' })).rejects.toThrow('退出试看');
  await expect(host.dispatch(saveWork)).rejects.toThrow('退出试看');
  await host.dispatch(acceptCardRequest(host, card.cardId));
  await host.dispatch({ ...saveClip, clipId: mainClip(host).id });
  const { templates, templateNotice } = host.getSnapshot();
  expect(templateNotice).toBe('已存为个人画件「片名卡」');
  expect(templates.components.find((item) => item.id === templateId)).toMatchObject({
    source: 'user',
    runtime: 'html',
    defaultProps: { title: '第一集' },
  });
  await expect(
    callDirector(host, 'inspect_work', { templateKind: 'component', templateQuery: templateId }),
  ).resolves.toMatchObject({
    templates: { items: [{ id: templateId, source: 'user', userPriority: true }], total: 1 },
  });
}

async function reuseScene(host: WorkbenchHostController, directory: string) {
  await host.dispatch({ type: 'create_work', directory, title: '第二集' });
  await host.dispatch({ type: 'insert_component_template', templateId });
  const payload = mainClip(host).takes[0]?.payload;
  assert(payload?.kind === 'custom_scene');
  expect(payload).toMatchObject({ runtime: 'html', templateId, props: { title: '第一集' } });
  expect(readFileSync(join(directory, payload.path), 'utf8')).toBe(code);
  await host.dispatch(saveWork);
  expect(host.getSnapshot().templateNotice).toBe(
    '已存为个人成片配方「系列片」（含同步保存的个人风格）',
  );
  expectPersonalCatalog(host);
}

function expectPersonalCatalog(host: WorkbenchHostController) {
  const { templates } = host.getSnapshot();
  expect(templates.components.find((c) => c.id === templateId)?.source).toBe('user');
  expect(templates.blueprints.find((b) => b.id === blueprintId)).toMatchObject({
    source: 'user',
    defaultStyleKitId: styleKitId,
    recommendedComponentIds: [templateId],
  });
  expect(templates.styleKits.find((s) => s.id === styleKitId)?.source).toBe('user');
}

async function importAndCreate(root: string, packFilePath: string) {
  const templatesDirectory = join(root, 'team', 'templates');
  const choose = vi
    .fn<() => Promise<string | undefined>>()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValue(packFilePath);
  const host = new WorkbenchHostController({
    config: new AppConfigStore(join(root, 'second-config')),
    templatesDirectory,
    chooseTemplatePackImportPath: choose,
  });
  try {
    await host.dispatch(importPack);
    expect(host.getSnapshot().templateNotice).toBeUndefined();
    expect(existsSync(templatesDirectory)).toBe(false);
    await host.dispatch(importPack);
    expectPersonalCatalog(host);
    expect(host.getSnapshot().templateNotice).toBe(
      '已导入模板包「团队视觉包」：1 个画件、1 套风格、1 个配方',
    );
    expect(existsSync(join(templatesDirectory, 'components', templateId, 'scene.ts'))).toBe(true);
    await host.dispatch({
      type: 'create_work',
      directory: join(root, 'third'),
      title: '第三集',
      blueprintId,
    });
    expect(currentWork(host).templateContext).toEqual({ blueprintId, styleKitId });
    await host.dispatch({ type: 'insert_component_template', templateId });
    expect(mainClip(host).takes[0]?.payload).toMatchObject({ templateId });
    await host.dispatch(remove);
    expect(host.getSnapshot().templates.components.some((c) => c.id === templateId)).toBe(false);
    expect(host.getSnapshot().templateNotice).toBe('已移除个人模板');
    await expect(host.dispatch({ ...remove, id: 'html_kinetic_headline' })).rejects.toThrow(
      '内置模板',
    );
    // 将真实导出包中 pack.json 的本地头与中央目录项同时替换为等长的越界路径。
    const bytes = readFileSync(packFilePath);
    const before = host.getSnapshot();
    bytes.write('../escape', bytes.indexOf('pack.json'));
    bytes.write('../escape', bytes.lastIndexOf('pack.json'));
    writeFileSync(packFilePath, bytes);
    await expect(host.dispatch(importPack)).rejects.toThrow('ZIP');
    expect(host.getSnapshot().templates).toEqual(before.templates);
    expect(host.getSnapshot().templateNotice).toBe(before.templateNotice);
    expect(existsSync(join(templatesDirectory, 'components', templateId))).toBe(false);
  } finally {
    await host.close();
  }
}

it('正式 HTML 画面可跨作品复用，并连同配方和风格打包导入独立工作台', async () => {
  const choose = vi.fn<(name: string) => Promise<string | undefined>>();
  await withMediaWork(
    async (host, _, root) => {
      const notices: string[] = [];
      host.subscribe(({ templateNotice }) => {
        if (templateNotice) notices.push(templateNotice);
      });
      await captureScene(host);
      await reuseScene(host, join(root, 'second'));
      const file = join(root, 'team.ltpack');
      choose.mockResolvedValueOnce(undefined).mockResolvedValueOnce(file);
      const previous = host.getSnapshot().templateNotice;
      await host.dispatch(exportPack);
      expect(host.getSnapshot().templateNotice).toBe(previous);
      expect(existsSync(file)).toBe(false);
      await host.dispatch(exportPack);
      expect(choose).toHaveBeenCalledWith(exportPack.name);
      expect(host.getSnapshot().templateNotice).toBe('已导出模板包「团队视觉包」');
      expect(notices.at(-1)).toBe('已导出模板包「团队视觉包」');
      expect(notices.join('')).not.toContain(root);
      await importAndCreate(root, file);
    },
    { chooseTemplatePackExportPath: choose },
  );
});

it('无原生对话框的宿主明确拒绝导入与导出', async () => {
  await withMediaWork(async (host) => {
    await expect(host.dispatch(importPack)).rejects.toThrow('当前环境不支持选择模板包文件');
    await expect(host.dispatch(exportPack)).rejects.toThrow('当前环境不支持选择模板包保存位置');
    expect(host.getSnapshot().templateNotice).toBeUndefined();
  });
});

it('已读完个人目录的旧扫描不能吞掉写后刷新，导出复用同一个个人提供器', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'linetest-catalog-')));
  const templatesDirectory = join(root, 'catalog');
  const user = new UserTemplateCatalogProvider(templatesDirectory);
  const host = new WorkbenchHostController({
    config: new AppConfigStore(join(root, 'config')),
    templatesDirectory,
    templateProviders: [user, createBuiltinTemplateProvider()],
    chooseTemplatePackExportPath: async () => join(root, 'recipe.ltpack'),
  });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await host.dispatch({ type: 'create_work', directory: join(root, 'work'), title: '片头' });
    await host.dispatch({ type: 'insert_component_template', templateId: 'html_kinetic_headline' });
    const scan = user.listTemplates.bind(user);
    const calls = vi.spyOn(user, 'listTemplates').mockImplementationOnce(async () => {
      const stale = await scan();
      await gate;
      return stale;
    });
    const previous = host.dispatch(refresh);
    await vi.waitFor(() => expect(calls).toHaveBeenCalledOnce());
    const saving = host.dispatch(saveWork);
    const file = join(templatesDirectory, 'templates', 'blueprints', blueprintId + '.json');
    await vi.waitFor(() => expect(existsSync(file)).toBe(true));
    release();
    await Promise.all([previous, saving]);
    expect(host.getSnapshot().templates.blueprints.find((b) => b.id === blueprintId)?.source).toBe(
      'user',
    );
    expect(calls).toHaveBeenCalledTimes(2);
    await host.dispatch({ ...exportPack, componentIds: [] });
    expect(calls).toHaveBeenCalledTimes(3);
  } finally {
    release();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
