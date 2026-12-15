import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain } from 'electron';
import { DesktopRequestSchema } from '@linetest/contracts';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import { readReadyVideoProxy } from '../../domains/media/ingest/proxy-manager.js';
import { prepareRecognitionWav } from '../../infra/media/speech-recognition-wav.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { acceptEdit, currentWork, withMediaWork } from '../fixtures/media-fixtures.js';

async function checkSettings(host: WorkbenchHostController) {
  const win = new BrowserWindow({
    width: 1240,
    height: 920,
    show: false,
    webPreferences: {
      preload: join(process.cwd(), 'preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  ipcMain.handle('workbench:snapshot', () => host.getSnapshot());
  ipcMain.handle('workbench:dispatch', (_, request: unknown) =>
    host.dispatch(DesktopRequestSchema.parse(request)),
  );
  const stop = host.subscribe((snapshot) => win.webContents.send('workbench:changed', snapshot));
  const wait = async (expression: string) => {
    for (let i = 0; i < 150; i++) {
      if (await win.webContents.executeJavaScript(expression)) return;
      await delay(30);
    }
    throw new Error(
      expression +
        ' 超时 ' +
        String(await win.webContents.executeJavaScript('document.body.innerText')),
    );
  };
  const click = (text: string) =>
    wait(`(() => {
    const b = Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)} && !b.disabled);
    if (!b) return false;
    b.click();
    return true;
  })()`);
  try {
    await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
    await click('设置');
    await wait(
      "document.body.innerText.includes('分析缓存') && document.body.innerText.includes('/ 5 GB')",
    );
    for (const [theme, label] of [
      ['dark', '深色'],
      ['light', '浅色'],
    ] as const) {
      await click(label);
      await wait(`document.querySelector('#workbench').dataset.theme==='${theme}'`);
    }
    await click('清空');
    await click('取消');
    assert(host.getSnapshot().analysisCacheBytes);
    await click('清空');
    await click('确认清空');
    await wait(
      "document.body.innerText.includes('已用 0 B') && !document.querySelector('[role=dialog]')",
    );
    assert.equal(host.getSnapshot().analysisCacheBytes, 0);
  } finally {
    stop();
    ipcMain.removeHandler('workbench:dispatch');
    ipcMain.removeHandler('workbench:snapshot');
    win.destroy();
  }
}

async function run() {
  const {
    LINETEST_FFMPEG_PATH: ffmpeg,
    LT_TEST_AV1: av1,
    LT_TEST_RESOURCES: resources,
  } = process.env;
  assert(ffmpeg && av1 && resources);
  assert(app.getAppPath().startsWith(process.cwd()));
  symlinkSync(resources, join(app.getAppPath(), 'resources'), 'junction');
  const runFfmpeg = (...args: string[]) =>
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', ...args]);
  const source = join(process.cwd(), 'av1.mp4');
  runFfmpeg(
    '-i',
    av1,
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=2',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    source,
  );
  const signal = new AbortController().signal;
  const checkFrames = (path: string) => {
    const frames = runFfmpeg(
      '-i',
      path,
      '-vf',
      'scale=1:1',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-',
    );
    assert.equal(frames.length, 60);
    assert(frames.every((v, i) => (i >= 36 && i < 54 ? v > 200 : v < 40)));
  };
  checkFrames(source);
  const old = process.env.LINETEST_TEST_OLD_FFMPEG;
  if (old)
    await withMediaWork(async (host) => {
      await host.dispatch({ type: 'set_ffmpeg_path', path: old });
      await host.dispatch({ type: 'import_asset', filePath: source });
      await host['current']?.analysis.settled();
      const [state] = Object.values(host.getSnapshot().assetAnalysis);
      assert.equal(state?.status, 'unsupported', JSON.stringify(state));
      console.info('旧版 FFmpeg', state);
    });
  await withMediaWork(async (host, directory, root) => {
    await host.dispatch({ type: 'import_asset', filePath: source });
    await host['current']?.analysis.settled();
    const asset = currentWork(host).assets[0];
    assert(asset);
    const result = host['current']?.analysis.understanding(asset.id);
    assert(result?.audio.hasAudio, JSON.stringify(host.getSnapshot().assetAnalysis));
    // 片尾黑场仅 0.2 秒，按 0.5 秒的最短镜头规则并入前一镜。
    assert.deepEqual(
      result.shots.map((shot) => shot.startTick),
      [0, 72000],
    );
    assert(result.shots.every((shot) => shot.quality && shot.composition));
    const detail = await host.readAssetUnderstanding(asset.id);
    assert(detail.shots.every((shot) => shot.jpeg?.length));
    const wav = await prepareRecognitionWav(
      { kind: 'file', filePath: source },
      join(root, 'speech.wav'),
      signal,
      ffmpeg,
    );
    assert(Math.abs(wav.durationTicks - 120000) < 2000);
    const proxy = readReadyVideoProxy(directory, asset);
    assert(proxy, JSON.stringify(host.getSnapshot().videoProxies));
    checkFrames(proxy.proxyPath);
    await acceptEdit(host, 'propose_timeline_edit', {
      summary: '加入合成 AV1 片段',
      commands: [
        {
          type: 'add_clip',
          trackId: 'main',
          clip: {
            id: 'av1',
            title: '合成画面',
            range: { startTick: 0, endTick: 120000 },
            activeTakeId: 'take',
            takes: [{ id: 'take', label: '原片', payload: { kind: 'media', assetId: asset.id } }],
          },
        },
      ],
    });
    const work = currentWork(host);
    const output = join(directory, 'exports', 'output.mp4');
    let pipeline = '';
    await exportWorkToMp4(
      work,
      directory,
      { aspectRatio: '16:9', format: 'mp4', widthPx: 320, heightPx: 180, fps: work.fps },
      {
        outputPath: output,
        signal,
        ffmpegPath: ffmpeg,
        onTiming(report) {
          pipeline = report.pipeline;
        },
      },
    );
    assert.match(pipeline, /^ffmpeg-/);
    checkFrames(output);
    const other = join(root, 'other');
    await host.dispatch({ type: 'create_work', directory: other, title: '第二个作品' });
    await host.dispatch({ type: 'import_asset', filePath: source });
    await host['current']?.analysis.settled();
    const second = currentWork(host).assets[0];
    assert(second);
    assert.equal(host['current']?.analysis.understanding(second.id)?.analyzedAt, result.analyzedAt);
    console.info({
      pipeline,
      shots: result.shots.length,
      bytes: host.getSnapshot().analysisCacheBytes,
    });
    await host.dispatch({ type: 'close_work' });
    await checkSettings(host);
    for (const workDir of [directory, other])
      assert(
        existsSync(
          join(workDir, '.linetest/analysis', asset.sha256.slice(0, 16), 'understanding.json'),
        ),
      );
  });
}

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
