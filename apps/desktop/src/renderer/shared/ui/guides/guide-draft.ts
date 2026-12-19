import type { AspectRatio, LibraryGuide } from '@linetest/contracts';
import type { GuideMediaDraft } from './guide-media-file';

export type GuideDraft = {
  name: string;
  description: string;
  category: LibraryGuide['category'];
  text: string;
  reference: string;
  remix: boolean;
  inherit: boolean;
  aspect: AspectRatio;
  media: GuideMediaDraft;
};

const changes = '## 我的改动\n\n';
const detached = '只参考原指导的文字，重新设计画面，不沿用原画件、风格包和画幅。';
const base = '\n\n## 原模板指导（与我的改动冲突时，以我的改动为准）\n\n';
const wordsOnly =
  '\n\n## 原模板指导（仅参考文字，不套用其中的画件、风格包或画幅，我的改动优先）\n\n';

/** 只拆分编辑器写出的完整标记。手写正文和缺失分隔标题的内容都按原文保留。 */
function sections(body: string) {
  if (!body.startsWith(changes)) return;
  for (const separator of [base, wordsOnly]) {
    const offset = body.indexOf(separator, changes.length);
    if (offset >= 0)
      return {
        text: body.slice(changes.length, offset),
        reference: body.slice(offset + separator.length),
      };
  }
}

function summary(body: string) {
  return Array.from(body.trim().replace(/\s+/gu, ' ')).slice(0, 80).join('');
}

/** 副本继承封面和设计，样片文件始终归原模板。重复改编只保留一层原指导。 */
export function startDraft(item: LibraryGuide | undefined, editing: boolean): GuideDraft {
  if (!item)
    return {
      name: '',
      category: undefined,
      description: '',
      text: '',
      reference: '',
      media: { cover: undefined },
      remix: false,
      inherit: false,
      aspect: '9:16',
    };
  const body = item.body;
  const fields =
    sections(body) ??
    (editing && !item.design ? { text: body, reference: '' } : { text: '', reference: body });
  return {
    ...fields,
    category: item.category,
    name: editing ? item.name : item.name.slice(0, 55).replace(/[\uD800-\uDBFF]$/u, '') + ' · 副本',
    description:
      item.description !== summary(fields.text || fields.reference) ? item.description : '',
    media: { cover: item.cover },
    remix: !!fields.reference,
    inherit: !!item.design,
    aspect: item.design?.aspectRatio ?? '9:16',
  };
}

/** 画面继承关闭后，原文里可能还有“沿用画件”的建议，需将其明确标为仅供参考。 */
export function guideBody(draft: GuideDraft, hasDesign: boolean) {
  const text = draft.text.trim();
  const reference = draft.reference.trim();
  if (!reference) return text;
  if (!text && (!hasDesign || draft.inherit)) return reference;
  return changes + (text || detached) + (draft.inherit ? base : wordsOnly) + reference;
}

export function guideFromDraft(draft: GuideDraft, item: LibraryGuide | undefined, id: string) {
  const body = guideBody(draft, !!item?.design);
  const intro = summary(draft.text.trim() || draft.reference);
  const first = intro.split(/[。！？；，,.!?]/u).find((part) => part.trim()) ?? intro;
  const guide: LibraryGuide = {
    id,
    ...(draft.category && { category: draft.category }),
    name: draft.name.trim() || Array.from(first.trim()).slice(0, 18).join(''),
    description: draft.description.trim() || intro,
    body,
    ...(draft.inherit && item?.design && { design: { ...item.design, aspectRatio: draft.aspect } }),
    ...(draft.media.cover && { cover: draft.media.cover }),
  };
  return guide;
}
