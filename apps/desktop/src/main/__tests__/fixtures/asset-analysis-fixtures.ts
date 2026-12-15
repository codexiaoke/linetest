import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi, expect } from 'vitest';

const bundled = fileURLToPath(
  new URL(
    '../../../../vendor/ffmpeg/' +
      process.platform +
      '-' +
      process.arch +
      '/' +
      (process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
    import.meta.url,
  ),
);
const candidate = process.env.LINETEST_FFMPEG_PATH ?? bundled;
/** 只运行明确指定或当前仓库随包的 FFmpeg；二者都不存在时跳过真实媒体用例。 */
export const testFfmpeg = existsSync(candidate) ? candidate : undefined;

/** 合成一秒黑场和一秒白场，按需加入正弦音，原片位于测试临时目录。 */
export function makeAnalysisVideo(path: string, withAudio = true, audioSeconds = 2) {
  if (!testFfmpeg) throw new Error('缺少随包 FFmpeg');
  execFileSync(testFfmpeg, [
    '-nostdin',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=black:s=96x64:r=10:d=1',
    '-f',
    'lavfi',
    '-i',
    'color=white:s=96x64:r=10:d=1',
    ...(withAudio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=' + audioSeconds] : []),
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map',
    '[v]',
    ...(withAudio ? ['-map', '2:a', '-c:a', 'aac'] : []),
    '-c:v',
    'mpeg4',
    path,
  ]);
}

export function makeManyShots(path: string) {
  if (!testFfmpeg) throw new Error('缺少随包 FFmpeg');
  execFileSync(testFfmpeg, [
    '-nostdin',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    "nullsrc=s=64x64:r=10:d=13,geq=lum='if(mod(floor(N/5),2),235,16)':cb=128:cr=128",
    '-c:v',
    'mpeg4',
    path,
  ]);
}

/** 可中止的真实测试子进程。只有开始处理素材才写 PID，读取后可核对操作系统是否仍持有该进程。 */
export function fakeAnalysisBinary(root: string, mode: 'hold' | 'unsupported') {
  const command = join(root, 'analysis-' + mode),
    pidFile = command + '.pid';
  writeFileSync(
    command,
    '#!' +
      process.execPath +
      '\n' +
      "const fs=require('node:fs'); if(process.argv.includes('-version')){ console.log('ffmpeg version fixture\\nconfiguration: --disable-gpl'); }else{fs.writeFileSync(" +
      JSON.stringify(pidFile) +
      ',String(process.pid));' +
      (mode === 'hold'
        ? 'setInterval(()=>{},1000);'
        : "console.error('Decoder (codec av1) not found');process.exitCode=1;") +
      '}',
    { mode: 0o700 },
  );
  return {
    command,
    async pid() {
      await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 5_000 });
      return Number(readFileSync(pidFile, 'utf8'));
    },
  };
}
export async function expectReaped(pid: number) {
  await vi.waitFor(
    () => expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' })),
    { timeout: 5_000 },
  );
}

/** 在测试中暂停代理或识别，让工具能确定性地查询排队中的状态。 */
export function analysisGate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

/** Node 队列测试只替代离屏调用，真实模型和 IPC 由 composition.electron.test 覆盖。 */
export async function fixtureComposition(
  _ffmpeg: string,
  _path: string,
  shots: readonly unknown[],
) {
  const box = { x: 0, y: 0, width: 0.5, height: 0.5, confidence: 0.95 };
  return shots.map(() => ({
    faceCount: 1,
    faces: [box],
    subjects: [{ ...box, category: 'person' }],
    text: [box],
    emptyArea: { x: 0, y: 0.5, width: 1, height: 0.5 },
  }));
}
