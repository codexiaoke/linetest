import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILM_FONTS } from '../../packages/contracts/src/work/film-fonts.ts';

const dir =
  process.argv[2] ?? fileURLToPath(new URL('../../apps/desktop/resources/fonts/', import.meta.url));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const notices = readFileSync(join(dir, 'FONT_NOTICES.txt'), 'utf8').replaceAll('\r\n', '\n');
// 锁定完整授权原文和来源。仅校验目录中的自报哈希无法发现字体和声明被一起替换。
if (digest(notices) !== '923d2ae122cd1254ed6a123e319273f7a30b5b8f707e162dcdd4be39ba2e0f22')
  throw new Error('字体许可声明与已审核版本不符');
const approved = new Set(['FONT_NOTICES.txt']);
for (const { id } of FILM_FONTS) {
  const name = id + '.woff2';
  const bytes = readFileSync(join(dir, name));
  const record = notices.split('\n').find((line) => line.startsWith(id + ' '));
  if (!record?.endsWith('SHA-256 ' + digest(bytes))) throw new Error('字体哈希不符 ' + name);
  approved.add(name);
}
for (const name of readdirSync(dir))
  if (!approved.has(name)) throw new Error('未审核的随包文件 ' + name);
console.log('成片字体与第三方许可校验通过');
