import type { ComposerSkillItem } from '../composer-skills';
import s from '../InlineSkillInput.module.css';
import type { InlineModel } from '../../collaboration/names';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CUBE_PATHS = [
  'M12 2.75L20 7.35V16.65L12 21.25L4 16.65V7.35L12 2.75Z',
  'M12 12L20 7.35',
  'M12 12L4 7.35',
  'M12 12V21.25',
];

/** 生成与 Hugeicons CubeIcon 视觉一致的内联立方体 SVG 节点，用于嵌入 contentEditable。 */
function createCubeSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', s.skillTokenIcon ?? '');
  for (const d of CUBE_PATHS) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
  }
  return svg;
}

export function createSkillTokenNode(
  skill: Pick<ComposerSkillItem, 'id' | 'label'>,
): HTMLSpanElement {
  const span = document.createElement('span');
  span.contentEditable = 'false';
  span.dataset.skillId = skill.id;
  span.dataset.skillLabel = skill.label;
  span.className = s.skillToken ?? '';
  span.appendChild(createCubeSvg());
  const labelEl = document.createElement('span');
  labelEl.textContent = skill.label;
  span.appendChild(labelEl);
  return span;
}

/** 名称只负责显示。凭账号和型号定位，避免用户配置的两个同名模型互相替代。 */
export function createModelToken(model: Pick<InlineModel, 'id' | 'label'>) {
  const token = document.createElement('span');
  token.contentEditable = 'false';
  token.dataset.modelId = model.id;
  token.dataset.modelLabel = model.label;
  token.title = '移除点名 · ' + model.label;
  token.className = s.modelToken ?? '';
  token.textContent = '@' + model.label;
  return token;
}

export function draftNodes(value: string, model?: InlineModel) {
  if (model && value.startsWith('@' + model.label, model.at)) {
    return [
      document.createTextNode(value.slice(0, model.at)),
      createModelToken(model),
      document.createTextNode(value.slice(model.at + model.label.length + 1)),
    ];
  }
  return value ? [document.createTextNode(value)] : [];
}
