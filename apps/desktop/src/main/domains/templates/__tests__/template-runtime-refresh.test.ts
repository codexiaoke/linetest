import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  formatSceneTemplateHeader,
  parseSceneTemplateHeader,
  SCENE_TEMPLATE_IDS,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  stripSceneTemplateHeader,
  type SceneTemplateId,
} from '@linetest/contracts';
import { buildSceneTemplate } from '../stage/scene-templates.js';
import { inspectSceneTemplateSource } from '../versioning/template-versioning.js';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 模板渲染源码内容哈希与 `SCENE_TEMPLATE_RUNTIME_VERSION` 联动守护。
 * 若任一模板渲染正文哈希相对记录值发生变化而版本号未递增，立刻失败并提示递增版本号。
 */
function assertTemplateRuntimeVersionSynced(
  currentVersion: number,
  recordedVersion: number,
  currentHashes: Readonly<Record<SceneTemplateId, string>>,
  recordedHashes: Readonly<Record<SceneTemplateId, string>>,
): void {
  const changed: string[] = [];
  for (const id of SCENE_TEMPLATE_IDS) {
    const actual = currentHashes[id];
    const expected = recordedHashes[id];
    if (actual !== expected) {
      changed.push(`${id} (${actual})`);
    }
  }
  if (changed.length > 0 && currentVersion <= recordedVersion) {
    throw new Error(
      `模板渲染源码内容已变更（${changed.join('、')}），但 SCENE_TEMPLATE_RUNTIME_VERSION 仍为 ${currentVersion} 未递增！请先递增 packages/contracts/src/scene-template-meta.ts 中的 SCENE_TEMPLATE_RUNTIME_VERSION，再同步更新本单测中的版本与内容哈希快照。`,
    );
  }
  if (changed.length > 0) {
    throw new Error(
      `SCENE_TEMPLATE_RUNTIME_VERSION 已递增至 ${currentVersion}，请同步更新本单测中的 RECORDED_TEMPLATE_RUNTIME_VERSION 与 RECORDED_TEMPLATE_BODY_HASHES（变更项：${changed.join('、')}）。`,
    );
  }
  if (currentVersion !== recordedVersion) {
    throw new Error(
      `SCENE_TEMPLATE_RUNTIME_VERSION（${currentVersion}）与单测记录版本（${recordedVersion}）不一致，请核对同步。`,
    );
  }
}

const RECORDED_TEMPLATE_RUNTIME_VERSION = 5;

const RECORDED_TEMPLATE_BODY_HASHES: Readonly<Record<SceneTemplateId, string>> = {
  overlay_news_bug: 'baa162795d41b33edc1326e972d077d5f33a2eaecf20dc1b2e8018205e07bf2f',
  overlay_news_ticker: '03b5e32118a8fd3fccbf3ff9ffa61995d1c77ee523d2f4ce2ddc6e34e4cc7df5',
  overlay_part_callout: '4b069cf75a614610a89be98328927c708666f7bd5329fc9a4fcc5bc23fb0b409',
  overlay_spec_card: '5cc878c12f5be4f3c55e8c06642082d3bf678f9fdeacd44fed808840addbff34',
  overlay_quote_card: '2855d179a21bf8a11e845c4eb76a52f5b761496135d12d289a53f98536d22888',
  overlay_price_tag: 'f8463dd6085508d0e1b6aec25d78b12b9353ba2e1740bac024838a7254f94678',
  overlay_phone_mockup: '97c092590730ce4cecc1e83f6b6ef188729678304f317af2c369f02038ad0f84',
  overlay_laptop_mockup: '942e71ddeac6ee6de5c978b7aa77441eee919ceebef3bee38d2e8ab8123fec5e',
  overlay_split_screen: 'd15e4c520120a7529a43f061e68fd44e1ace8fd1b3e1e6cd74643cc5534c0325',
  overlay_picture_in_picture: '49b8c4fdb85bc87c36159b4f6b43e90da48c00a194b45602737c74ba69493d31',
  overlay_keyword_pop: '2de2e153a1a4a14453b6029735a332886b88b541a8a7ca28f33183093902db42',
  overlay_talking_callout: '9cd3eae6a2c65a3a3e904d43a8f4024295d8a47179dd8000026e8c30c01505a4',
  overlay_vlog_title: 'ff4a12086f380f365cbee8e9dc716e9d0949c03d7e473107b22957d6c94953f9',
  overlay_location_stamp: 'bea7dad6945053c5a4dd715419d90760a0e5323174567b42aca7a80f8183e23e',
  overlay_letterbox_caption: '521e28c8d3ff09c2f56561896de9b5396b79d6aebfeeca187c33ad2cb70b2771',
  overlay_camera_rec: '7f3ef074aa88088c63957c81401e19552802bcb43d0ae8ede2a9a7b4f194052c',
  overlay_polaroid_note: '738d4ea74589aef96d3c17a4cca79e8b78c91f8f78aaff86b02b5fa4b5b080bf',
  overlay_chapter_card: 'f341eec4617ef94a83a118fe7f71eb358716425721993a61cf87b37e1ef88cc4',
  three_hero_stage: '5ffcbaf6b2a900e19532bf3e8ffc8ff85cc7ae0677449e5791625b99b0eedb9d',
  canvas_blueprint_orbit: 'eb4530683a197bc6479fa27bdfb942c9f87cb5e0a3b5c5b17a4f2113ca2a8001',
  canvas_corkboard_stage: '71e9ce34014e69d7c09b828b4a18cea881b668e83937219e247fec793fbd1915',
  canvas_wish_pond_stage: '40473c17d4b9dcb258dbb284046f19ec588ddd268aba1c1395996b1349246929',
  canvas_chapter_title: 'e252612944fdb9f0891eb87547630d4ef16e5b7fb0f795aeaccd5063b689b1f3',
  canvas_metric_hero: '35b89eb3106b3539cb3de73cfc1ca680b7816d5c92a62306676e9b50a404db82',
  canvas_flow_pipeline: '0771f39056406f3c19a80b8b28ae885ab7632fb115a6d3f4fe8a1e04553f736b',
  principle_token_stream: '047c5150dac3d7d47fa49b267b1da2f81aa856319790167413ce9f70fdf5d51f',
  principle_formula_stage: '944a0e164a58e99e881885b34acc0afc67d6d36591f8bbdeef2c86812ed8974d',
  principle_matrix_grid: '5c515919e7d2864f38e28e1a2c3e66bf530c0cfec7f3b38b09e7345e8933fa8c',
  principle_distribution_compare:
    '5031dafd747a77a4ce511d1c492780f776f7c963d0197912377066aaf20cd717',
  principle_param_sweep: 'a73f056c8154a0a8c29f0c486a60bfc8e4ac17dcdc6f0185e395b3f4ce7c76ae',
  principle_timeline_bars: 'd12dc018ce0c87e43288017a4c75f6b002629e001080556bfa748960bba68112',
};

describe('原理与舞台模板运行时版本标记与哈希守护', () => {
  it('全部内置模板均在源码首行写入标准 @linetest-template 版本标记，并可精确解析与剥离', () => {
    for (const id of SCENE_TEMPLATE_IDS) {
      const built = buildSceneTemplate(id);
      const firstLine = built.code.split('\n', 1)[0];
      expect(firstLine).toBe(formatSceneTemplateHeader(id, SCENE_TEMPLATE_RUNTIME_VERSION));
      expect(parseSceneTemplateHeader(built.code)).toEqual({
        templateId: id,
        runtimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
      });
      const stripped = stripSceneTemplateHeader(built.code);
      expect(parseSceneTemplateHeader(stripped)).toBeNull();
      expect(stripped.length).toBeGreaterThan(100);
    }
  });

  it('模板源码内容哈希快照守护：源码变更而未递增 SCENE_TEMPLATE_RUNTIME_VERSION 时必须失败', () => {
    const currentHashes = Object.fromEntries(
      SCENE_TEMPLATE_IDS.map((id) => [
        id,
        sha256(stripSceneTemplateHeader(buildSceneTemplate(id).code)),
      ]),
    ) as Record<SceneTemplateId, string>;

    assertTemplateRuntimeVersionSynced(
      SCENE_TEMPLATE_RUNTIME_VERSION,
      RECORDED_TEMPLATE_RUNTIME_VERSION,
      currentHashes,
      RECORDED_TEMPLATE_BODY_HASHES,
    );

    const mutatedHashes: Record<SceneTemplateId, string> = {
      ...currentHashes,
      principle_matrix_grid: 'deadbeef'.repeat(8),
    };
    expect(() =>
      assertTemplateRuntimeVersionSynced(
        RECORDED_TEMPLATE_RUNTIME_VERSION,
        RECORDED_TEMPLATE_RUNTIME_VERSION,
        mutatedHashes,
        currentHashes,
      ),
    ).toThrow(/SCENE_TEMPLATE_RUNTIME_VERSION.*未递增/);

    expect(() =>
      assertTemplateRuntimeVersionSynced(
        RECORDED_TEMPLATE_RUNTIME_VERSION + 1,
        RECORDED_TEMPLATE_RUNTIME_VERSION,
        mutatedHashes,
        currentHashes,
      ),
    ).toThrow(/同步更新本单测中的 RECORDED_TEMPLATE_RUNTIME_VERSION/);
  });

  it('旧版无标记源码可可靠识别为对应模板，纯手写画面零误判，无法识别的疑似模板归入 unidentified', () => {
    for (const id of SCENE_TEMPLATE_IDS) {
      const legacyCode = stripSceneTemplateHeader(buildSceneTemplate(id).code);
      const inspected = inspectSceneTemplateSource(
        { path: 'scenes/legacy-renamed.ts' },
        legacyCode,
      );
      expect(inspected, id).toEqual({
        status: 'outdated',
        templateId: id,
        runtimeVersion: null,
        detectedBy: 'legacy_signature',
      });
    }

    const v1Code = `${formatSceneTemplateHeader('principle_matrix_grid', 1)}\n${stripSceneTemplateHeader(buildSceneTemplate('principle_matrix_grid').code)}`;
    expect(
      inspectSceneTemplateSource({ path: 'scenes/principle_matrix_grid-1.ts' }, v1Code),
    ).toEqual({
      status: 'outdated',
      templateId: 'principle_matrix_grid',
      runtimeVersion: 1,
      detectedBy: 'header',
    });

    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/custom-wave.ts' },
        'export function renderFrame(ctx) { ctx.clear(ctx.theme.background); }',
      ),
    ).toEqual({ status: 'not_template' });

    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/act-mystery.ts' },
        '// === Linetest 原理模板共享底座 ===\nexport function renderFrame(ctx) {}',
      ).status,
    ).toBe('unidentified');

    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/future.ts' },
        '// @linetest-template principle_quantum_gate@1\nexport function renderFrame() {}',
      ).status,
    ).toBe('unidentified');

    const formulaLegacy = stripSceneTemplateHeader(
      buildSceneTemplate('principle_formula_stage').code,
    );
    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/principle_matrix_grid-conflict.ts' },
        formulaLegacy,
      ).status,
    ).toBe('unidentified');

    // 内置 HTML 画件分轨按 HTML_BUILTIN_RUNTIME_VERSION 检测。
    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/html_kinetic_headline-1.ts', templateId: 'html_kinetic_headline' },
        '// @linetest-template html_kinetic_headline@1\nexport function renderFrame() { return { html: "<div>ok</div>" }; }',
      ),
    ).toEqual({
      status: 'outdated',
      templateId: 'html_kinetic_headline',
      runtimeVersion: 1,
      detectedBy: 'header',
    });
    expect(
      inspectSceneTemplateSource(
        { path: 'scenes/html_kinetic_headline-2.ts', templateId: 'html_kinetic_headline' },
        '// @linetest-template html_kinetic_headline@2\nexport function renderFrame() { return { html: "<div>ok</div>" }; }',
      ),
    ).toEqual({
      status: 'current',
      templateId: 'html_kinetic_headline',
      runtimeVersion: 2,
    });
  });
});
