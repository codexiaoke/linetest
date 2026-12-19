import {
  CustomSceneSchema,
  formatSceneTemplateHeader,
  HTML_BUILTIN_RUNTIME_VERSION,
  isBuiltinHtmlTemplateId,
  type BuiltinHtmlTemplateId,
  type CustomScene,
} from '@linetest/contracts';
import { z } from 'zod';
import { BUILTIN_HTML_COMPONENTS } from './catalog.js';
import { propsSchema } from './props-schemas.js';
import prelude from './sources/prelude.tpl.js?raw';
import halftone from './sources/halftone.tpl.js?raw';
import kinetic from './sources/kinetic.tpl.js?raw';
import bento from './sources/bento.tpl.js?raw';
import editorial from './sources/editorial.tpl.js?raw';
import punch from './sources/punch.tpl.js?raw';
import hud from './sources/hud.tpl.js?raw';
import lowerThird from './sources/lower-third.tpl.js?raw';
import keynote from './sources/keynote.tpl.js?raw';
import app from './sources/app.tpl.js?raw';
import architecture from './sources/architecture.tpl.js?raw';
import film from './sources/film.tpl.js?raw';
import dv from './sources/dv.tpl.js?raw';
import quote from './sources/quote.tpl.js?raw';
import outro from './sources/outro.tpl.js?raw';

import tech from './sources/tech/common.tpl.js?raw';
import trace from './sources/tech/trace.tpl.js?raw';
import diff from './sources/tech/diff.tpl.js?raw';
import bisect from './sources/tech/bisect.tpl.js?raw';
import queue from './sources/tech/queue.tpl.js?raw';
import branch from './sources/tech/branch.tpl.js?raw';
import retrieval from './sources/tech/retrieval.tpl.js?raw';
import studio from './sources/studio/common.tpl.js?raw';
import beacon from './sources/studio/beacon.tpl.js?raw';
import citrus from './sources/studio/citrus.tpl.js?raw';
import arcade from './sources/studio/arcade.tpl.js?raw';
import prism from './sources/studio/prism.tpl.js?raw';
import rally from './sources/studio/rally.tpl.js?raw';
import ink from './sources/studio/ink.tpl.js?raw';
import bloom from './sources/studio/bloom.tpl.js?raw';
import orbit from './sources/studio/orbit.tpl.js?raw';
import folio from './sources/studio/folio.tpl.js?raw';
import radio from './sources/studio/radio.tpl.js?raw';
import mosaic from './sources/studio/mosaic.tpl.js?raw';
import gauge from './sources/studio/gauge.tpl.js?raw';

import beaconPlate from './sources/studio/photos/beacon.jpg?inline';
import citrusPlate from './sources/studio/photos/citrus.jpg?inline';
import rallyPlate from './sources/studio/photos/rally.jpg?inline';
import inkPlate from './sources/studio/photos/ink.jpg?inline';
import bloomPlate from './sources/studio/photos/bloom.jpg?inline';
import folioPlate from './sources/studio/photos/folio.jpg?inline';
import radioPlate from './sources/studio/photos/radio.jpg?inline';
import mosaicPlate from './sources/studio/photos/mosaic.jpg?inline';
import arcadePlate from './sources/studio/photos/arcade.jpg?inline';

// 每个技术图解只携带自身的演示逻辑，说明文字与演示数据保留为可编辑参数。
function diagram(source: string) {
  return [studio, tech, source].join('\n');
}

/** 只内嵌本画件的画面底片，随源码离线复制，作品不依赖安装路径或联网。 */
function withPlate(body: string, plate: string) {
  return [studio, `const plate = ${JSON.stringify(plate)};`, body].join('\n');
}

const bodies: Record<BuiltinHtmlTemplateId, string> = {
  html_trace: diagram(trace),
  html_diff: diagram(diff),
  html_bisect: diagram(bisect),
  html_queue: diagram(queue),
  html_branch: diagram(branch),
  html_retrieval: diagram(retrieval),
  html_kinetic_headline: kinetic,
  html_beacon: withPlate(beacon, beaconPlate),
  html_citrus: withPlate(citrus, citrusPlate),
  html_arcade: withPlate(arcade, arcadePlate),
  html_prism: studio + '\n' + prism,
  html_rally: withPlate(rally, rallyPlate),
  html_ink: withPlate(ink, inkPlate),
  html_bloom: withPlate(bloom, bloomPlate),
  html_orbit: studio + '\n' + orbit,
  html_folio: withPlate(folio, folioPlate),
  html_radio: withPlate(radio, radioPlate),
  html_mosaic: withPlate(mosaic, mosaicPlate),
  html_gauge: studio + '\n' + gauge,
  html_halftone_poster: halftone,
  html_bento_showcase: bento,
  html_talking_editorial_card: editorial,
  html_talking_punch_banner: punch,
  html_talking_tech_hud: hud,
  html_talking_lower_third: lowerThird,
  html_keynote_stat_hero: keynote,
  html_app_walkthrough_frame: app,
  html_principle_architecture: architecture,
  html_vlog_film_diary: film,
  html_vlog_dv_finder: dv,
  html_quote_spotlight: quote,
  html_outro_cta_card: outro,
};

/** 保留合法的作品变量绑定，实际值由作品准备阶段统一解析。 */
export function validateBuiltinHtmlTemplateProps(
  templateId: string,
  props: unknown = {},
): { ok: true; data: CustomScene['props'] } | { ok: false; message: string } {
  if (!isBuiltinHtmlTemplateId(templateId))
    return { ok: false, message: '未知 HTML 画件 ' + templateId };
  const result = propsSchema(templateId).safeParse(props, { error: z.locales.zhCN().localeError });
  if (result.success) return { ok: true, data: CustomSceneSchema.shape.props.parse(result.data) };
  const message = result.error.issues
    .map((issue) => ['props', ...issue.path].join('.') + '：' + issue.message)
    .join('；');
  return { ok: false, message };
}

/** 每段源码独立保存，无外部导入，文案只进入 props，不插入代码。 */
export function buildBuiltinHtmlTemplate(templateId: string, props?: unknown) {
  const meta = BUILTIN_HTML_COMPONENTS.find((entry) => entry.id === templateId);
  if (!meta || !isBuiltinHtmlTemplateId(templateId))
    throw new Error('未知 HTML 画件 ' + templateId);
  const checked = validateBuiltinHtmlTemplateProps(templateId, props);
  if (!checked.ok) throw new Error(checked.message);
  const source = [
    formatSceneTemplateHeader(templateId, HTML_BUILTIN_RUNTIME_VERSION),
    `const opaqueBackdrop = ${meta.opaqueBackdrop};`,
    prelude,
    bodies[templateId],
  ].join('\n');
  return {
    runtime: 'html' as const,
    source,
    props: checked.data,
    durationTicks: meta.defaultDurationTicks,
    opaqueBackdrop: meta.opaqueBackdrop,
  };
}
