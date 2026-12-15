import { posix } from 'node:path';
import {
  ComponentTemplateMetaSchema,
  DEFAULT_WORK_VISUAL_THEME,
  DirectorBlueprintSchema,
  StyleKitSchema,
  TemplatePackManifestSchema,
  type TemplateId,
} from '@linetest/contracts';
import { z } from 'zod';
import { inspectScenes } from '../capture/inspect.js';
import { alignProps } from '../capture/props.js';
import { personalId, type PersonalTemplate } from '../capture/storage.js';
import { assertPortableMetadata } from '../registry/metadata.js';

const decoder = new TextDecoder('utf-8', { fatal: true });
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const componentSchema = ComponentTemplateMetaSchema.extend({
  sourceFile: z.enum(['scene.ts', 'scene.js']).default('scene.ts'),
});

type Files = Map<string, Buffer>;

function consume(files: Files, path: string) {
  const data = files.get(path);
  if (!data) throw new Error('模板包引用了缺失或重复的文件');
  files.delete(path);
  // 只允许已消费文件的父目录记录，不接受孤立目录。
  for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir))
    files.delete(dir + '/');
  return data;
}

function readObject(files: Files, path: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(decoder.decode(consume(files, path)));
  } catch {
    // 不回显 SyntaxError 中的原始文本片段，避免把畸形包内容泄漏到界面提示。
    throw new Error('模板包清单 JSON 格式无效');
  }
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') throw new Error('模板包清单无效');
  assertPortableMetadata(raw);
  return raw;
}

function userMeta(files: Files, path: string) {
  const raw = readObject(files, path);
  if ('thumbnailDataUrl' in raw) delete raw.thumbnailDataUrl;
  if ('legacySceneTemplateId' in raw) delete raw.legacySceneTemplateId;
  return { ...raw, source: 'user' };
}

function component(files: Files, path: string) {
  const { sourceFile, ...meta } = componentSchema.parse(userMeta(files, path));
  const base = 'components/' + personalId(meta.id) + '/';
  if (path !== base + 'manifest.json') throw new Error('画件标识和清单路径不符');
  const code = consume(files, base + sourceFile);
  if (code.length > 256 * 1024) throw new Error('画件源码过大');
  const source = decoder.decode(code);
  Object.assign(meta, alignProps(meta.defaultProps, meta.propsFields));
  return { kind: 'component' as const, meta, source };
}

function collectIds(items: PersonalTemplate[], files: Files) {
  const ids = new Set<TemplateId>();
  for (const { meta } of items) {
    const id = personalId(meta.id);
    if (ids.has(id)) throw new Error('模板包内标识重复');
    ids.add(id);
    const path = 'thumbnails/' + id + '.png';
    if (files.has(path) && !consume(files, path).subarray(0, png.length).equals(png))
      throw new Error('模板缩略图无效');
  }
  if (!ids.size || files.size) throw new Error('模板包为空或含未声明的文件');
}

/** 文件必须由唯一的清单路径消费；确认不存在孤立或缺失条目后才允许试跑画件。 */
export async function validatePack(files: Files) {
  const pack = TemplatePackManifestSchema.parse(readObject(files, 'pack.json'));
  personalId(pack.id);
  const components = pack.components.map((path) => component(files, path));
  const styleKits = pack.styleKits.map((path) => {
    const meta = StyleKitSchema.parse(userMeta(files, path));
    if (path !== 'styles/' + meta.id + '.json') throw new Error('风格包标识和清单路径不符');
    return { kind: 'style_kit' as const, meta };
  });
  const blueprints = pack.blueprints.map((path) => {
    const meta = DirectorBlueprintSchema.parse(userMeta(files, path));
    if (path !== 'blueprints/' + meta.id + '.json') throw new Error('配方标识和清单路径不符');
    return { kind: 'blueprint' as const, meta };
  });
  const items = [...components, ...styleKits, ...blueprints];
  collectIds(items, files);
  const opacity = await inspectScenes(
    components.map(({ meta, source }) => ({
      source,
      runtime: meta.runtime,
      props: meta.defaultProps,
      defaultDurationTicks: meta.defaultDurationTicks,
      theme: DEFAULT_WORK_VISUAL_THEME,
    })),
  );
  for (const [index, { meta }] of components.entries()) {
    // 所有运行时均与隔离预审结果核对透明度，禁止包内清单伪造透明叠层属性。
    if (meta.opaqueBackdrop !== opacity[index]) throw new Error('画件透明度声明与画面不符');
  }
  const idOf = ({ meta }: PersonalTemplate) => meta.id;
  return {
    items,
    summary: {
      packId: pack.id,
      packName: pack.name,
      version: pack.version,
      components: components.map(idOf),
      styleKits: styleKits.map(idOf),
      blueprints: blueprints.map(idOf),
    },
  };
}
