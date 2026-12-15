import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_WORK_VISUAL_THEME,
  WorkDocumentSchema,
  type CustomSceneRuntime,
} from '@linetest/contracts';
import {
  createBuiltinTemplateProvider,
  TemplateRegistry,
  UserTemplateCatalogProvider,
} from '../../index.js';

export const html =
  'export function renderFrame({props}: {props: {title: string}}) {return {html:"<div>"+props.title+"</div>",opaqueBackdrop:false}}';
export const svg = 'export function renderFrame({width}) {return "<rect width=\\""+width+"\\"/>"}';
export const info = { name: '标题卡', tagline: '主标题', description: '用于片头' };

export function library(configDir: string) {
  const userProvider = new UserTemplateCatalogProvider(configDir);
  const registry = new TemplateRegistry({
    providers: [createBuiltinTemplateProvider(), userProvider],
  });
  return { configDir, userProvider, registry };
}

export function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'linetest-capture-')));
  const workDirectory = join(root, 'work');
  mkdirSync(join(workDirectory, 'scenes'), { recursive: true });
  function clip(id: string, runtime: CustomSceneRuntime, startTick: number, code: string) {
    const path = 'scenes/' + id + '.ts';
    writeFileSync(join(workDirectory, path), code);
    const payload = {
      kind: 'custom_scene',
      path,
      runtime,
      props: { title: '片头', visible: true, count: 2, lines: ['一句', '两句'] },
    };
    return {
      id,
      title: id,
      activeTakeId: 'take',
      range: { startTick, endTick: startTick + (startTick ? 150000 : 30000) },
      takes: [{ id: 'take', label: '原稿', payload }],
    };
  }
  const work = WorkDocumentSchema.parse({
    schemaVersion: 1,
    metadata: { id: 'work', title: '示例' },
    aspectRatio: '9:16',
    visualTheme: DEFAULT_WORK_VISUAL_THEME,
    fps: { numerator: 30, denominator: 1 },
    audioMix: { duckingEnabled: false, duckingGainDb: -5 },
    tracks: [
      {
        id: 'main',
        kind: 'main',
        title: '主轨',
        clips: [clip('end', 'svg', 60000, svg), clip('start', 'html', 0, html)],
      },
    ],
    transitions: [],
    annotations: [],
    assets: [],
  });
  const catalog = library(join(root, 'config'));
  return {
    ...catalog,
    root,
    work,
    workDirectory,
    source: join(workDirectory, 'scenes/start.ts'),
    input: { work, workDirectory, configDir: catalog.configDir, clipId: 'start', ...info },
  };
}
