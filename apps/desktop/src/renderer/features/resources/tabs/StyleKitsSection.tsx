import { promptReferenceLabel } from '@linetest/contracts';
import type { DraftReference } from '../../../shared/model';
import { Badge, Button, Disclosure } from '../../../shared/ui';
import type { ResourcePanelProps } from '../model/types';
import { DeleteTemplateAction } from '../templates/DeleteTemplateAction';
import s from '../components/TemplateThumbCard.module.css';

/** 当前标记只认作品快照，派发请求或创建修改卡不会提前切换。 */
export function StyleKitsSection({
  templates,
  view,
  send,
  onUseTemplateWithDirector,
}: Partial<ResourcePanelProps>) {
  if (!templates?.styleKits.length) return null;
  // 目录较长时优先展示画件，折叠标题仍然告诉创作者正在使用的配色。
  const selected = templates.styleKits.find(
    (kit) => kit.id === view?.work.templateContext?.styleKitId,
  );
  const title = selected ? '成片风格包 · ' + selected.name : '成片风格包';
  return (
    <Disclosure title={title} defaultOpen={templates.styleKits.length <= 8}>
      <div className={s.grid}>
        {templates.styleKits.map((kit) => {
          const current = view?.work.templateContext?.styleKitId === kit.id;
          const palette = kit.palettePreview;
          const ref = {
            kind: 'template' as const,
            templateKind: 'style_kit' as const,
            templateId: kit.id,
          };
          const chip: DraftReference = { ...ref, label: promptReferenceLabel(ref, kit.name) };
          return (
            <article key={kit.id} className={s.card} data-current={current} title={kit.description}>
              <div className={s.palette} aria-hidden="true">
                {[palette.background, palette.surface, palette.foreground, palette.accent].map(
                  (color, index) => (
                    <span key={index} style={{ backgroundColor: color }} />
                  ),
                )}
              </div>
              <strong>
                {kit.name} {kit.source === 'user' && <Badge>我的</Badge>}
                {current && <Badge tone="accent">当前</Badge>}
              </strong>
              <small>{kit.tagline}</small>
              <div className={s.actions}>
                <Button
                  size="xs"
                  variant="subtle"
                  aria-label={'换风格 ' + kit.name}
                  disabled={view?.status !== 'base' || !send}
                  onClick={() => void send?.({ type: 'apply_style_kit', styleKitId: kit.id })}
                >
                  换风格
                </Button>
                <Button
                  size="xs"
                  aria-label={'让导演换肤 ' + kit.name}
                  disabled={!onUseTemplateWithDirector}
                  onClick={() =>
                    onUseTemplateWithDirector?.('请将成片风格换为「' + kit.name + '」。', chip)
                  }
                >
                  让导演换肤
                </Button>
                {kit.source === 'user' && send && (
                  <DeleteTemplateAction kind="style_kit" item={kit} send={send} />
                )}
              </div>
            </article>
          );
        })}
      </div>
    </Disclosure>
  );
}
