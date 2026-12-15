import type { WorkbenchSnapshot } from '@linetest/contracts';
import { clearActiveTimelineDrag, writeTimelineDrag, type Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import { SceneTemplatePreviewIcon } from './SceneTemplatePreviewIcon';
import { PrimitivePreviewIcon } from './PrimitivePreviewIcon';
import { DeleteTemplateAction } from '../templates/DeleteTemplateAction';
import s from './TemplateThumbCard.module.css';

export type ComponentEntry = WorkbenchSnapshot['templates']['components'][number];

const fallback = {
  kinetic: 'narration',
  bento: 'kanban_board',
  talking_head: 'callout_card',
  product: 'metric_hud',
  principle: 'diagram_graph',
  vlog: 'pip_frame',
  stage: 'quote_card',
  overlay: 'callout_card',
  container: 'pip_frame',
} as const;

function Preview({ item }: { item: ComponentEntry }) {
  if (item.thumbnailDataUrl)
    return (
      <img src={item.thumbnailDataUrl} alt={item.name + '预览'} loading="lazy" draggable={false} />
    );
  return item.legacySceneTemplateId ? (
    <SceneTemplatePreviewIcon kind={item.legacySceneTemplateId} />
  ) : (
    <PrimitivePreviewIcon kind={fallback[item.category]} />
  );
}

/** 只有旧场景标识能走既有拖拽协议，目录插入与导演引用始终使用画件自身的标识。 */
export function TemplateThumbCard({
  item,
  editable,
  send,
  suggest,
}: {
  item: ComponentEntry;
  editable: boolean;
  send: Send | undefined;
  suggest: ((prompt: string) => void) | undefined;
}) {
  const legacyId = editable && item.source === 'builtin' ? item.legacySceneTemplateId : undefined;
  const prompt = '请使用画件模板「' + item.name + '」（' + item.id + '）制作下一段画面：';
  return (
    <article
      className={s.card}
      data-kind={item.id}
      title={item.description}
      draggable={Boolean(legacyId)}
      onDragStart={(event) => {
        if (legacyId)
          writeTimelineDrag(event.dataTransfer, {
            kind: 'scene_template',
            templateId: legacyId,
            preferredTrackKind: item.trackPreference === 'overlay' ? 'overlay' : 'main',
            durationTicks: item.defaultDurationTicks,
          });
      }}
      onDragEnd={clearActiveTimelineDrag}
    >
      <div className={s.preview}>
        <Preview item={item} />
      </div>
      <strong>{item.name}</strong>
      <div className={s.actions}>
        <Button
          size="xs"
          variant="subtle"
          disabled={!editable || !send}
          aria-label={'插入 ' + item.name}
          onClick={() => void send?.({ type: 'insert_component_template', templateId: item.id })}
        >
          插入
        </Button>
        <Button
          size="xs"
          disabled={!suggest}
          aria-label={'让导演用 ' + item.name}
          onClick={() => suggest?.(prompt)}
        >
          让导演用
        </Button>
        {item.source === 'user' && send && (
          <DeleteTemplateAction kind="component" item={item} send={send} />
        )}
      </div>
    </article>
  );
}
