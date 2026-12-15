import { Add01Icon, Mic01Icon } from '@hugeicons/core-free-icons';
import { Button, Dialog, Icon } from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import s from '../SettingsPage.module.css';

/** 云端和本地服务各自打开对应表单，只有用户保存后才创建配置。 */
export function SpeechProfileEmptyState({
  busy,
  onConfigureCloud,
  onConfigureLocal,
}: {
  busy: boolean;
  onConfigureCloud: () => void;
  onConfigureLocal: () => void;
}) {
  return (
    <div className={`${s.card} ${f.emptyState}`}>
      <span className={s.iconTile}>
        <Icon icon={Mic01Icon} size={18} />
      </span>
      <strong>还没有配置配音</strong>
      <p className={s.cardDesc}>接入豆包、阿里百炼等云端服务，或使用本地克隆语音。</p>
      <div className={f.emptyActions}>
        <Button size="md" variant="primary" disabled={busy} onClick={onConfigureCloud}>
          <Icon icon={Add01Icon} size={15} />
          配置云端配音
        </Button>
        <Button size="md" variant="subtle" disabled={busy} onClick={onConfigureLocal}>
          配置本地克隆语音
        </Button>
      </div>
    </div>
  );
}

/** 删除配音配置二次确认框。 */
export function DeleteSpeechProfileDialog({
  profileName,
  busy,
  onCancel,
  onConfirm,
}: {
  profileName: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog title="删除配音" close={() => !busy && onCancel()}>
      <p>确定删除「{profileName}」？</p>
      <div className={f.formActions}>
        <Button disabled={busy} onClick={onCancel}>
          取消
        </Button>
        <Button variant="danger" disabled={busy} onClick={onConfirm}>
          删除
        </Button>
      </div>
    </Dialog>
  );
}
