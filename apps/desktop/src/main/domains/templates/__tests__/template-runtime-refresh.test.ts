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

const RECORDED_TEMPLATE_RUNTIME_VERSION = 4;

const RECORDED_TEMPLATE_BODY_HASHES: Readonly<Record<SceneTemplateId, string>> = {
  overlay_news_bug: '633383b3b8c2c9551e82b587433c4d12f762c18d62e746da0dd00de9ebef2ba4',
  overlay_news_ticker: '0f9ac265a1e6cc9e7a329419f94876f30780fb8936ee917e67946e5f75ca70b7',
  overlay_part_callout: '86503b45a151154205e76cd312fbed7aa0e06c3e9e3d21e68c150b706c51dd6e',
  overlay_spec_card: '55169aace82d5303ed5cf67d475ef8baebbc82ad01046d59bb6daa4ac0dc991f',
  overlay_quote_card: '62df95ea308b090d8b3fb890f772e1cf1e1541efcb2cb69ace0642736167794b',
  overlay_price_tag: '367e578050243bfebb96a6a18295ba74f04fb7ec39478608df261b7a98c44f04',
  overlay_phone_mockup: '07967e32c3d9f8ba7789be3472c72df21dffa5f1ecf496d3193fb2b10ec9d7f3',
  overlay_laptop_mockup: '7fc82d11c4ca7e62f4dea04a80e64b174d97daa65098ed81b7cc290e67e263c8',
  overlay_split_screen: 'ee3427ab20f9b187f5f85b26d986e33523df598c1f52d0091096d6f0ebf3db1c',
  overlay_picture_in_picture: 'eee0e985fce8bd8e08bb27b0886ae6542e513b4e339521730d2b6187095983ad',
  overlay_keyword_pop: '7e0cbdf5bd1db2f4d27cd107d3066d8de27327aceb3bfca22e3ac3c3979c1c9d',
  overlay_talking_callout: 'da78adf349cf0de348fc9a429a433efa51b6f9183fc1c2171de587d0af334e6e',
  overlay_vlog_title: '7b8d387e1ed6e99efa8e64242994b5b8ee42d2eaa6dd8aaee1c0f649bbfb0e7b',
  overlay_location_stamp: 'bea7dad6945053c5a4dd715419d90760a0e5323174567b42aca7a80f8183e23e',
  overlay_letterbox_caption: '521e28c8d3ff09c2f56561896de9b5396b79d6aebfeeca187c33ad2cb70b2771',
  overlay_camera_rec: 'd3854fc095643233d292dd57b032dd002eeee5b2f0aada513bc08ea037172e0d',
  overlay_polaroid_note: '55dede7e23984f9e8c2ae86bf139ff58a65e096bfa9604aac20380ab4f2c4141',
  overlay_chapter_card: 'f341eec4617ef94a83a118fe7f71eb358716425721993a61cf87b37e1ef88cc4',
  three_hero_stage: 'c9f89ab581e1ce514edf39cb979940e0368c7683de825f97d46d6c0a95bcead2',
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
  principle_timeline_bars: 'ea69d44c770e58f6b856f10d14d47e392868e21a36c33b93aec26edde82000f5',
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
  });
});
