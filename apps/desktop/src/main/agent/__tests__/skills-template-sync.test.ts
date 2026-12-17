import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ACTIVE_BUILTIN_HTML_TEMPLATE_IDS,
  ACTIVE_SCENE_TEMPLATE_IDS,
  BUILTIN_STYLE_KITS,
  LEGACY_RETIRED_HTML_TEMPLATE_IDS,
  LEGACY_RETIRED_SCENE_TEMPLATE_IDS,
} from '@linetest/contracts';
import { expect, it } from 'vitest';
import { BUILTIN_DIRECTOR_BLUEPRINTS } from '../../domains/templates/html-builtin/index.js';
import { repoRoot } from '../../infra/app-paths.js';

function collectMarkdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectMarkdownFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
  }
  return out.sort();
}

const skillsRoot = join(repoRoot(), 'skills', 'linetest-director');
const retiredIds: readonly string[] = [
  ...LEGACY_RETIRED_SCENE_TEMPLATE_IDS,
  ...LEGACY_RETIRED_HTML_TEMPLATE_IDS,
];
const activeCatalogIds = new Set<string>([
  ...ACTIVE_BUILTIN_HTML_TEMPLATE_IDS,
  ...ACTIVE_SCENE_TEMPLATE_IDS,
  ...BUILTIN_STYLE_KITS.map((kit) => kit.id),
  ...BUILTIN_DIRECTOR_BLUEPRINTS.map((bp) => bp.id),
]);

it('所有导演技能文档不包含已退役模板 ID 或旧虚拟技能 style-packs，且引用的模板 ID 均存在于活跃目录', () => {
  const files = collectMarkdownFiles(skillsRoot);
  expect(files.length).toBeGreaterThan(10);
  const templateIdPattern = /`((?:html|principle|overlay|three|canvas|style|bp)_[a-z0-9_]+)`/g;
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    expect(content, file).not.toContain('style-packs');
    for (const retired of retiredIds) {
      expect(content, `${file} 不应再推荐已退役模板 ${retired}`).not.toContain(retired);
    }
    for (const match of content.matchAll(templateIdPattern)) {
      const id = match[1];
      if (!id) continue;
      expect(activeCatalogIds.has(id), `${file} 引用了未登记或已退役模板标识 ${id}`).toBe(true);
    }
  }
});

it('packaging/references/templates.md 完整覆盖 6 套风格包与全部 33 套活跃画件', () => {
  const doc = readFileSync(join(skillsRoot, 'packaging', 'references', 'templates.md'), 'utf8');
  for (const kit of BUILTIN_STYLE_KITS) expect(doc, kit.id).toContain(kit.id);
  for (const id of [...ACTIVE_BUILTIN_HTML_TEMPLATE_IDS, ...ACTIVE_SCENE_TEMPLATE_IDS]) {
    expect(doc, id).toContain(id);
  }
});
