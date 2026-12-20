import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import { log, warn } from 'node:console';
import '../../website/js/templates-en.js';

const guides = join(import.meta.dirname, '../../apps/desktop/resources/guides');
const site = join(import.meta.dirname, '../../website');
const english = globalThis.LinetestTemplatesEn;

// 这三套早期模板未声明设计画幅，按随包样片的实际尺寸展示。
const legacyRatios = {
  'lt-afterglow': '16:9',
  'lt-folded-hills': '16:9',
  'lt-notebook': '9:16',
};

function readTemplate(id) {
  const source = readFileSync(join(guides, id, 'SKILL.md'), 'utf8');
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(source);
  if (!header) throw new Error(`${id} 缺少 frontmatter`);
  // 随包模板使用单行文本字段，标题只从正文提取。
  const fields = new Map();
  for (const [, key, raw] of header[1].matchAll(/^([\w-]+):[ \t]+(.+)$/gmu)) {
    const value = raw.trim().replace(/^(['"])(.*)\1$/u, '$2');
    fields.set(key, value);
  }
  const category = fields.get('category');
  const description = fields.get('description');
  const title = /^# +(.+)$/mu.exec(source.slice(header[0].length))?.[1].trim();
  const aspectRatio = fields.get('aspectRatio') ?? legacyRatios[id];
  if (fields.get('name') !== id || !category || !description || !title) {
    throw new Error(`${id} 的名称、分类、描述或标题无效`);
  }
  if (!['16:9', '9:16'].includes(aspectRatio)) throw new Error(`${id} 缺少有效的画幅`);
  const translation = english.templates[id];
  if (!translation?.title || !translation.description || !english.categories[category]) {
    warn(`${id} 缺少英文标题、描述或分类，缺失项将显示中文`);
  }
  return {
    id,
    category,
    title,
    description,
    aspectRatio,
    cover: `./assets/templates/${id}/cover.jpg`,
    preview: `./assets/templates/${id}/preview.mp4`,
  };
}

// 避免重写相同字节导致增量部署重复上传媒体。
function syncFile(path, bytes) {
  if (existsSync(path) && readFileSync(path).equals(bytes)) return;
  writeFileSync(path, bytes);
}

const templates = readdirSync(guides, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name.startsWith('lt-'))
  .map((entry) => entry.name)
  .sort()
  .map(readTemplate);
if (!templates.length) throw new Error('未找到随包模板');
for (const { id } of templates) {
  const dir = join(site, 'assets/templates', id);
  mkdirSync(dir, { recursive: true });
  for (const file of ['cover.jpg', 'preview.mp4']) {
    syncFile(join(dir, file), readFileSync(join(guides, id, file)));
  }
}

const data = `// 由 pnpm website:templates 生成，请勿手动修改。
// prettier-ignore
globalThis.LinetestTemplates = Object.freeze([
${templates.map((item) => `  ${JSON.stringify(item)},`).join('\n')}
].map(Object.freeze));
`;
syncFile(join(site, 'js/templates-data.js'), Buffer.from(data));
log(`官网已同步 ${templates.length} 套模板`);
