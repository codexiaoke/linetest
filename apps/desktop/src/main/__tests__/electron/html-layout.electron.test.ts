import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron)(
  '离屏界面测量、提案诊断、滚动后点击与预览/导出像素一致',
  async () => {
    if (!electron) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./html-layout-runner.ts', import.meta.url),
      {
        ...(testFfmpeg && { LINETEST_FFMPEG_PATH: testFfmpeg }),
      },
    );
    console.info(stdout);
  },
  60000,
);

it.skipIf(!electron).each([
  ['compare', 'A/B 使用各自候选，采用后退出与导出一致'],
  ['random', '清空测量缓存后重复乱序渲染的位图一致'],
  ['margin', '文档的外边距示例在横竖屏均居中'],
  ['clip', '随列表移动的行内裁切在到位后可见'],
  ['scale', '缩放列表按局部坐标滚动，目标与镜头对齐'],
  ['pointer', '触点从点击时的位置出发，按当前帧目标插值，停在抵达位置'],
  ['tilt', '滚动后的倾斜镜头对准光标，仅建议修正作者的三维放大'],
  ['anchor', '由宿主命名的锚点参与测量'],
  ['cancel', '取消首次抽帧不影响同布局的导出和预览'],
  ['reuse', '含出画提示的静止四帧在两条导出链路各复用三帧'],
  ['cover', '透明空层不挡光标，不接收鼠标的不透明遮罩仍挡光标'],
  ['ellipsis', '单行主动省略不报截字，意外溢出仍报告'],
])(
  '界面复刻 %s · %s',
  async (scenario) => {
    if (!electron || (scenario === 'reuse' && !testFfmpeg)) return;
    await runElectronTest(electron, new URL('./html-regressions-runner.ts', import.meta.url), {
      LINETEST_LAYOUT_CASE: scenario,
      ...(testFfmpeg && { LINETEST_FFMPEG_PATH: testFfmpeg }),
    });
  },
  60000,
);

it.skipIf(!electron)(
  '待审 HTML 画面从单帧与逐帧入口检出叠印、SVG 遮挡、光标与操作对象出画',
  async () => {
    if (!electron) return;
    await runElectronTest(electron, new URL('./html-scan-runner.ts', import.meta.url));
  },
  60000,
);

it.skipIf(!electron)(
  '倾斜推镜时快门底图不带光标，导出每帧保留移动箭头',
  async () => {
    if (!electron) return;
    await runElectronTest(electron, new URL('./html-pointer-runner.ts', import.meta.url));
  },
  60000,
);
