import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { readCompositionAssets } from '../apps/desktop/src/main/domains/media/engine/composition-assets.ts';

const dir = fileURLToPath(new URL('../apps/desktop/resources/composition/', import.meta.url));
const read = (path) => readFileSync(path, 'utf8');
const notices = join(dir, 'THIRD_PARTY_NOTICES.txt');

// 只在重建 WASM 时读取 Cargo 实际目标依赖。普通打包离线核对审过的完整声明与产物配对。
function collect(work) {
  const registry = join(process.env.CARGO_HOME, 'registry/src/index.crates.io-1949cf8c6b5b557f');
  const texts = new Map();
  function add(name, file) {
    const text = read(file).trim();
    if (!text || /GNU (?:AFFERO |LESSER )?GENERAL PUBLIC LICENSE/i.test(text))
      throw new Error('构图许可异常 ' + name);
    texts.set(text, [...(texts.get(text) ?? []), name]);
  }
  add(
    'Rust 1.94.0 (MIT) https://github.com/rust-lang/rust/tree/1.94.0',
    join(work, 'rust-license'),
  );
  const packages = new Set(
    read(join(work, 'licenses-list'))
      .trim()
      .split('\n')
      .map((line) => line.replace(/ \(\*\)$/, '')),
  );
  for (const line of [...packages].sort()) {
    const [id, license] = line.split('|');
    const [name, v] = id.split(' ');
    const version = v.slice(1);
    const unicode =
      name === 'unicode-ident' &&
      version === '1.0.22' &&
      license === '(MIT OR Apache-2.0) AND Unicode-3.0';
    if (!unicode && !['MIT OR Apache-2.0', 'Apache-2.0 OR MIT'].includes(license))
      throw new Error('构图依赖许可未经批准 ' + line);
    const upstream = name === 'rten' || name.startsWith('rten-');
    const base = upstream ? join(work, 'rten-0.28.0') : join(registry, name + '-' + version);
    const url = upstream
      ? 'https://github.com/robertknight/rten/tree/v0.28.0'
      : 'https://crates.io/crates/' + name + '/' + version;
    add(
      name + ' ' + version + ' (MIT) ' + url,
      join(base, upstream ? 'LICENSE-MIT.txt' : 'LICENSE-MIT'),
    );
    if (unicode) add(name + ' ' + version + ' (Unicode-3.0)', join(base, 'LICENSE-UNICODE'));
  }
  add(
    'YuNet 2023mar (MIT) https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx',
    join(work, 'face-license'),
  );
  add(
    'NanoDet 2022nov (Apache-2.0) https://huggingface.co/opencv/object_detection_nanodet/resolve/5bfd47077350a726ad440dd7bd1e1e35e8ebcfb2/object_detection_nanodet_2022nov.onnx',
    join(work, 'subject-license'),
  );
  add(
    'PP-OCRv5 mobile det (Apache-2.0) https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d/inference.onnx',
    join(work, 'subject-license'),
  );
  return (
    [...texts]
      .map(([text, names]) => names.join('\n') + '\n\n' + text)
      .join('\n\n' + '='.repeat(64) + '\n\n') + '\n'
  );
}
if (process.argv[2]) writeFileSync(notices, collect(process.argv[2]));
await readCompositionAssets(dir);
for (const [file, expected] of Object.entries({
  'THIRD_PARTY_NOTICES.txt': 'ec4bcbc036f1461e3b161ac9bb198fe7b4c29af69364b976ba105ad242dade55',
  'rten.js': '620b870b70073b68090b174f87657fbfc4e2eede032f58f076329171d65e6976',
  'rten.d.ts': '71982a6c3b8f68ed21d4f3c2d7863054a35697c725cb2ad47d15ab215e522149',
})) {
  const actual = createHash('sha256')
    .update(read(join(dir, file)).replaceAll('\r\n', '\n'))
    .digest('hex');
  if (actual !== expected) throw new Error('构图产物或许可与已审核版本不符 ' + file + ' ' + actual);
}
process.stdout.write('构图模型、运行时与第三方许可校验通过\n');
