import type { ComposerSkillItem } from '../composer-skills';
import s from '../InlineSkillInput.module.css';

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

export function draftNodes(value: string) {
  return value ? [document.createTextNode(value)] : [];
}
