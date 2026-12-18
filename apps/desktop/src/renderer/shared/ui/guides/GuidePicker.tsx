import { useState } from 'react';
import { ArrowDown01Icon, Film01Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
import { sameCreativeGuide, type LibraryGuide, type WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../model/workbench-view';
import { Button } from '../controls/Button';
import { Dialog } from '../overlays/Dialog';
import { Icon } from '../primitives/Icon';
import { GuideEditor } from './GuideEditor';
import s from './GuidePicker.module.css';

type Legacy = WorkbenchSnapshot['templates']['blueprints'][number];
export type TemplateChoice = LibraryGuide | Legacy;
type Panel = 'list' | 'new' | { edit: LibraryGuide } | { remove: LibraryGuide };
type Props = {
  guides: readonly LibraryGuide[];
  legacy?: readonly Legacy[] | undefined;
  active?: TemplateChoice | undefined;
  send: Send;
  choose: (item?: TemplateChoice) => Promise<boolean>;
  compact?: boolean;
  disabled?: boolean;
  missingId?: string | undefined;
};

function GuideRow({
  guide,
  edit,
  remove,
  choose,
}: {
  guide: TemplateChoice;
  edit?: (guide: LibraryGuide) => void;
  remove?: (guide: LibraryGuide) => void;
  choose?: () => void;
}) {
  const [expanded, toggle] = useState(false);
  const old = 'directorNotes' in guide;
  const cover = old ? guide.thumbnailDataUrl : guide.cover;
  return (
    <div className={s.item}>
      <div className={s.content}>
        <Button className={s.summary} aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          {cover ? (
            <img className={s.thumb} alt="" src={cover} />
          ) : (
            <span className={s.thumb}>
              <Icon icon={Film01Icon} />
            </span>
          )}
          <span className={s.meta}>
            <strong>{guide.name}</strong>
            <small>{guide.description}</small>
          </span>
          <Icon icon={ArrowDown01Icon} size={14} />
        </Button>
        {expanded && <p>{old ? guide.directorNotes : guide.body}</p>}
        {expanded && !old && edit && remove && (
          <div className={s.actions}>
            <Button onClick={() => edit(guide)}>编辑模板</Button>
            <Button variant="danger" onClick={() => remove(guide)}>
              从模板库删除
            </Button>
          </div>
        )}
      </div>
      {choose && (
        <Button variant="subtle" aria-label={'使用 ' + guide.name} onClick={choose}>
          使用
        </Button>
      )}
    </div>
  );
}

function guideOptions({ guides, legacy, active, missingId, compact }: Props) {
  const oldId = active && 'directorNotes' in active ? active.id : undefined;
  const personal = legacy?.filter((item) => item.source === 'user' && item.id !== oldId) ?? [];
  const attached = active || missingId;
  const matching =
    active && 'body' in active ? guides.find((item) => sameCreativeGuide(item, active)) : undefined;
  const detached = compact && active && 'body' in active && !matching;
  return { personal, attached, matching, detached };
}

function GuideList({
  options,
  select,
  show,
}: {
  options: Props;
  select: (item?: TemplateChoice) => Promise<void>;
  show: (panel: Panel) => void;
}) {
  const { guides, active, missingId, compact } = options;
  const { personal, attached, matching, detached } = guideOptions(options);
  const manage = {
    edit: (edit: LibraryGuide) => show({ edit }),
    remove: (remove: LibraryGuide) => show({ remove }),
  };
  return (
    <div className={s.stack}>
      {attached && (
        <section className={s.group}>
          <div className={s.actions}>
            <strong>当前使用</strong>
            <Button className={s.right} onClick={() => select()}>
              移除模板
            </Button>
          </div>
          {active ? (
            <GuideRow guide={matching ?? active} {...(matching && manage)} />
          ) : (
            <small>旧版模板 {missingId} 已不在本机。</small>
          )}
          {detached && (
            <small>此作品沿用保存时的版本。由于和本机模板库不一致，修改需手动确认。</small>
          )}
        </section>
      )}
      <section className={s.group}>
        <div className={s.actions}>
          <strong>我的模板</strong>
          <Button
            size="xs"
            title="重新读取本机模板"
            onClick={() => options.send({ type: 'refresh_template_catalog' })}
          >
            刷新
          </Button>
          <Button
            variant={guides.length ? 'subtle' : 'primary'}
            className={s.right}
            onClick={() => show('new')}
          >
            <Icon icon={PlusSignIcon} size={14} />
            写个模板
          </Button>
        </div>
        {!guides.length && <small>把常用的剪辑习惯写下来，下次做视频就能直接用。</small>}
        {guides
          .filter((guide) => guide !== matching)
          .map((guide) => (
            <GuideRow key={guide.id} guide={guide} {...manage} choose={() => select(guide)} />
          ))}
      </section>
      {!!personal.length && (
        <section className={s.group}>
          <strong>旧版模板</strong>
          {personal.map((guide) => (
            <GuideRow key={guide.id} guide={guide} choose={() => select(guide)} />
          ))}
        </section>
      )}
      <small>
        {compact
          ? '从下一轮对话开始参考，已有画面和声音保持不变。'
          : '模板只提供创作建议，你可以随时更换或移除。'}
      </small>
    </div>
  );
}

function panelDetails(panel?: Panel) {
  const remove = typeof panel === 'object' && 'remove' in panel ? panel.remove : undefined;
  const edit = typeof panel === 'object' && 'edit' in panel ? panel.edit : undefined;
  const title = remove
    ? '从模板库删除'
    : edit
      ? '编辑模板'
      : panel === 'new'
        ? '写个模板'
        : '创作模板';
  return { remove, edit, title };
}

/** 新建时暂存选择，工作台中由宿主保存；选择器关闭或取消不会改动作品。 */
export function GuidePicker(options: Props) {
  const [panel, show] = useState<Panel>();
  const { send, active, compact, missingId, disabled } = options;
  const name = active?.name ?? (missingId ? '旧版模板' : undefined);
  async function select(item?: TemplateChoice) {
    if (await options.choose(item)) show(undefined);
  }
  const { remove, edit, title } = panelDetails(panel);
  async function confirmRemove(item: LibraryGuide) {
    if (!(await send({ type: 'delete_creative_guide', id: item.id }))) return;
    if (!compact && active && 'body' in active && active.id === item.id) await options.choose();
    show('list');
  }
  return (
    <>
      <Button
        className={compact ? s.compact : s.trigger}
        onClick={() => show('list')}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-label={'创作模板，' + (name ?? '不使用')}
        title={name ?? '选择创作模板'}
      >
        <Icon icon={Film01Icon} size={14} />
        <span>{name ?? (compact ? '创作模板' : '不使用模板')}</span>
        <Icon icon={ArrowDown01Icon} size={13} />
      </Button>
      {panel && (
        <Dialog title={title} size="medium" close={() => show(undefined)}>
          {remove ? (
            <div className={s.stack}>
              <p>删除「{remove.name}」？已使用它的作品会保留原有内容。</p>
              <div className={s.actions}>
                <Button onClick={() => show('list')}>取消</Button>
                <Button variant="danger" className={s.right} onClick={() => confirmRemove(remove)}>
                  确认删除
                </Button>
              </div>
            </div>
          ) : panel === 'list' ? (
            <GuideList options={options} select={select} show={show} />
          ) : (
            <GuideEditor item={edit} send={send} back={() => show('list')} choose={select} />
          )}
        </Dialog>
      )}
    </>
  );
}

/** 正式作品里的快照优先于库里的同名版本，旧配方即便丢失也可解除。 */
export function WorkGuidePicker({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const { view, creativeGuides, templates } = snapshot;
  if (view.status === 'empty') return null;
  const context = view.work.templateContext;
  const active =
    context?.guide ?? templates.blueprints.find((item) => item.id === context?.blueprintId);
  return (
    <GuidePicker
      compact
      active={active}
      missingId={active ? undefined : context?.blueprintId}
      guides={creativeGuides}
      send={send}
      disabled={view.status !== 'base'}
      choose={(item) => send({ type: 'set_creative_guide', id: item?.id ?? null })}
    />
  );
}
