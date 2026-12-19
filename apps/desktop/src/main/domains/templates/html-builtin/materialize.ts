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

const bodies: Record<BuiltinHtmlTemplateId, string> = {
  html_kinetic_headline: kinetic,
  html_beacon: studio + '\n' + beacon,
  html_citrus: studio + '\n' + citrus,
  html_arcade: studio + '\n' + arcade,
  html_prism: studio + '\n' + prism,
  html_rally: studio + '\n' + rally,
  html_ink: studio + '\n' + ink,
  html_bloom: studio + '\n' + bloom,
  html_orbit: studio + '\n' + orbit,
  html_folio: studio + '\n' + folio,
  html_radio: studio + '\n' + radio,
  html_mosaic: studio + '\n' + mosaic,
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
