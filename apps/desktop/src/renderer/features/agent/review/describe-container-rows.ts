import { isContainerTemplateId, type ContainerTemplateId } from '@linetest/contracts';
import { containerLayout } from '@linetest/scene-runtime';
import type { CommandPresentation, ReviewCommand } from './describe-command-helpers';
import { clipTarget, type ReviewView } from './review-labels';

type TransformCmd = Extract<ReviewCommand, { type: 'set_transform' }>;
type ContainerLayout = ReturnType<typeof containerLayout>;

function extractContainerSpec(cmd: ReviewCommand) {
  if (cmd.type !== 'add_clip' && cmd.type !== 'add_take') return undefined;
  const payload =
    cmd.type === 'add_clip'
      ? cmd.clip.takes.find((t) => t.id === cmd.clip.activeTakeId)?.payload
      : cmd.take.payload;
  if (
    payload?.kind !== 'custom_scene' ||
    !payload.templateId ||
    !isContainerTemplateId(payload.templateId)
  ) {
    return undefined;
  }
  return { id: payload.templateId, props: payload.props };
}

function isTransformPair(
  first: ReviewCommand,
  second: ReviewCommand | undefined,
): second is TransformCmd {
  return (
    first.type === 'set_transform' &&
    first.aspectRatio === '16:9' &&
    second?.type === 'set_transform' &&
    second.aspectRatio === '9:16' &&
    first.clipId === second.clipId
  );
}

function matchContainerSlot(
  layout: ContainerLayout,
  first: TransformCmd,
  second: TransformCmd,
): number {
  return layout['16:9'].findIndex((_, index) =>
    [first, second].every(({ aspectRatio, transform: t }) => {
      const box = layout[aspectRatio][index];
      return (
        Boolean(box) &&
        t.fit === 'cover' &&
        t.x === box?.x &&
        t.y === box?.y &&
        t.width === box?.width &&
        t.height === box?.height
      );
    }),
  );
}

function containerSlotLabel(
  id: ContainerTemplateId,
  layout: ContainerLayout,
  aspect: '16:9' | '9:16',
  slot: number,
): string {
  const [a, b] = layout[aspect];
  return {
    overlay_phone_mockup: '手机样机',
    overlay_laptop_mockup: '笔记本样机',
    overlay_split_screen: a?.y !== b?.y ? '上下分屏' : '左右分屏',
    overlay_picture_in_picture: slot === 0 ? '画中画主画面' : '画中画小窗',
  }[id];
}

/** 仅合并与同卡容器洞口完全匹配的两条横竖屏定位命令，保留其他构图调整。 */
export function containerRows(
  commands: readonly ReviewCommand[],
  view: ReviewView,
): Map<ReviewCommand, CommandPresentation | null> {
  const rows = new Map<ReviewCommand, CommandPresentation | null>();
  const aspect = view && view.status !== 'empty' ? view.work.aspectRatio : '16:9';
  for (const cmd of commands) {
    const spec = extractContainerSpec(cmd);
    if (!spec) continue;
    const layout = containerLayout(spec.id, spec.props);
    for (const [i, first] of commands.entries()) {
      const second = commands[i + 1];
      if (first.type !== 'set_transform' || !isTransformPair(first, second)) continue;
      const slot = matchContainerSlot(layout, first, second);
      if (slot < 0) continue;
      const label = containerSlotLabel(spec.id, layout, aspect, slot);
      const { name, time } = clipTarget(first.clipId, view);
      rows.set(first, { group: '构图', detail: time, text: `把${name}放进${label}` });
      rows.set(second, null);
    }
  }
  return rows;
}
