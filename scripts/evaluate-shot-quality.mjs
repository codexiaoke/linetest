// 在仓库根目录运行 node scripts/evaluate-shot-quality.mjs [素材目录]。
// 只读原片，标准输出为逐镜 JSON 行，跳过的编码和总数写到标准错误。
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { runnerImport } from 'vite';

const root = resolve(process.argv[2] ?? join(homedir(), 'video/linetest-footage'));
const ffmpeg =
  process.env.LINETEST_FFMPEG_PATH ??
  resolve(
    'apps/desktop/vendor/ffmpeg',
    process.platform + '-' + process.arch,
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
  );
const analysis = resolve('apps/desktop/src/main/domains/media/engine');
const {
  module: { detectShots },
} = await runnerImport(join(analysis, 'shot-detection.ts'));
const {
  module: { analyzeShotQuality, QUALITY_REVISION },
} = await runnerImport(join(analysis, 'shot-quality.ts'));
const videos = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(
    (entry) =>
      entry.isFile() &&
      /\.(mp4|mov|webm|mkv|m4v|avi|mts|m2ts|mpg|mpeg|flv|wmv)$/iu.test(entry.name),
  )
  .map((entry) => join(entry.parentPath, entry.name))
  .sort();
let completed = 0,
  totalShots = 0;
for (const path of videos) {
  const file = relative(root, path);
  try {
    const shots = await detectShots(ffmpeg, path);
    const quality = await analyzeShotQuality(
      ffmpeg,
      path,
      shots,
      new globalThis.AbortController().signal,
    );
    for (const shot of shots)
      console.log(JSON.stringify({ file, ...shot, quality: quality[shot.index] }));
    completed++;
    totalShots += shots.length;
  } catch (error) {
    console.error(file, error.message);
    if (error.code !== 'UNSUPPORTED_CODEC') process.exitCode = 1;
  }
}
console.error({ revision: QUALITY_REVISION, videos: videos.length, completed, totalShots });
