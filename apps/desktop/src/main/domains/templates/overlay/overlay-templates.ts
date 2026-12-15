import {
  formatSceneTemplateHeader,
  isNewsProductOverlayId,
  OVERLAY_TEMPLATE_DEFAULTS,
  SCENE_TEMPLATE_CATALOG,
  validateOverlayTemplateProps,
  type NewsProductOverlayId,
  type OverlayTemplateId,
  type VideoToolInput,
} from '@linetest/contracts';
import { computeSubtitleOccupiedBounds } from '@linetest/scene-runtime';
import { buildNewsProductSource } from './news-product-templates.js';
import cameraRecTpl from './sources/camera-rec.tpl.js?raw';
import chapterCardTpl from './sources/chapter-card.tpl.js?raw';
import keywordPopTpl from './sources/keyword-pop.tpl.js?raw';
import letterboxCaptionTpl from './sources/letterbox-caption.tpl.js?raw';
import locationStampTpl from './sources/location-stamp.tpl.js?raw';
import polaroidNoteTpl from './sources/polaroid-note.tpl.js?raw';
import talkingCalloutTpl from './sources/talking-callout.tpl.js?raw';
import talkingHeadShellTpl from './sources/talking-head-shell.tpl.js?raw';
import vlogLocalEntryTpl from './sources/vlog-local-entry.tpl.js?raw';
import vlogLocalLayoutTpl from './sources/vlog-local-layout.tpl.js?raw';
import vlogPreludeTpl from './sources/vlog-prelude.tpl.js?raw';
import vlogTitleTpl from './sources/vlog-title.tpl.js?raw';

// 物化源码独立运行。两种画幅的字幕上沿由宿主推导，再按实际帧高等比换算。
const subtitleTop = {
  landscape: computeSubtitleOccupiedBounds({ aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 })
    .topRatio,
  portrait: computeSubtitleOccupiedBounds({ aspectRatio: '9:16', widthPx: 1080, heightPx: 1920 })
    .topRatio,
};

function applyTemplateTokens(template: string, tokens: Readonly<Record<string, string>>): string {
  let out = template;
  for (const [token, value] of Object.entries(tokens)) {
    out = out.replaceAll(token, () => value);
  }
  return out;
}

const vlogLocalLayout = applyTemplateTokens(vlogLocalLayoutTpl, {
  __LT_SUB_PORTRAIT__: String(subtitleTop.portrait),
  __LT_SUB_LANDSCAPE__: String(subtitleTop.landscape),
});

const cameraBody = applyTemplateTokens(cameraRecTpl, {
  __LT_SUB_PORTRAIT__: String(subtitleTop.portrait),
  __LT_SUB_LANDSCAPE__: String(subtitleTop.landscape),
});

const LOCAL_VLOG_BODIES = {
  overlay_vlog_title: [vlogTitleTpl, 'drawVlogTitle'],
  overlay_location_stamp: [locationStampTpl, 'drawLocationStamp'],
  overlay_polaroid_note: [polaroidNoteTpl, 'drawPolaroidNote'],
  overlay_chapter_card: [chapterCardTpl, 'drawChapterCard'],
} as const;

/** 两种口播包装共用卡片几何、折行和动效；渲染和排版检查按同一帧进度取外接框。 */
function buildTalkingHeadSource(templateId: 'overlay_keyword_pop' | 'overlay_talking_callout') {
  const keyword = templateId === 'overlay_keyword_pop';
  return applyTemplateTokens(talkingHeadShellTpl, {
    __LT_HEADER__: formatSceneTemplateHeader(templateId),
    __LT_PORTRAIT_W__: String(keyword ? 0.54 : 0.58),
    __LT_LANDSCAPE_W__: String(keyword ? 0.25 : 0.27),
    __LT_SUB_PORTRAIT__: String(subtitleTop.portrait),
    __LT_SUB_LANDSCAPE__: String(subtitleTop.landscape),
    __LT_BODY__: keyword ? keywordPopTpl : talkingCalloutTpl,
    __LT_TEMPLATE_ID__: templateId,
  });
}

/** 每个模板只物化自身用到的绘制函数，既有口播模板沿用原版正文。 */
function overlaySource(templateId: Exclude<OverlayTemplateId, NewsProductOverlayId>) {
  if (templateId === 'overlay_keyword_pop' || templateId === 'overlay_talking_callout') {
    return buildTalkingHeadSource(templateId);
  }
  const header = formatSceneTemplateHeader(templateId);
  if (templateId === 'overlay_letterbox_caption') {
    return header + '\n' + vlogPreludeTpl + letterboxCaptionTpl;
  }
  if (templateId === 'overlay_camera_rec') {
    return header + '\n' + vlogPreludeTpl + cameraBody;
  }
  const [body, draw] = LOCAL_VLOG_BODIES[templateId];
  return applyTemplateTokens(vlogLocalEntryTpl, {
    __LT_HEADER__: header,
    __LT_PRELUDE__: vlogPreludeTpl,
    __LT_LAYOUT__: vlogLocalLayout,
    __LT_BODY__: body,
    __LT_DRAW__: draw,
    __LT_TEMPLATE_ID__: templateId,
  });
}

/** 构造可独立转译的版本化源码，拒绝带未知字段或非法节拍的参数。 */
export function buildOverlayTemplate(
  templateId: OverlayTemplateId,
  props?: Readonly<VideoToolInput<'propose_custom_scene'>['props']>,
) {
  const checked = validateOverlayTemplateProps(
    templateId,
    props === undefined ? OVERLAY_TEMPLATE_DEFAULTS[templateId] : props,
  );
  if (!checked.ok) throw new Error(checked.message);
  const defaultProps = checked.data as VideoToolInput<'propose_custom_scene'>['props'];
  if (isNewsProductOverlayId(templateId)) {
    return { ...buildNewsProductSource(templateId, defaultProps), defaultProps };
  }
  const meta = SCENE_TEMPLATE_CATALOG.find((entry) => entry.id === templateId);
  if (!meta) throw new Error('未知透明包装模板：' + templateId);
  return { meta, code: overlaySource(templateId), defaultProps };
}
