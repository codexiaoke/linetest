import { Add01Icon, Mic01Icon } from '@hugeicons/core-free-icons';
import { Button, Dialog, Icon } from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import s from '../SettingsPage.module.css';

/** 未配置任何配音时的引导空态：macOS 支持一键启用系统免费朗读，Windows 直接引导云端配音。 */
export function SpeechProfileEmptyState({
  supportsSystemSay,
  busy,
  onEnableSystemVoice,
  onConfigureCloud,
}: {
  supportsSystemSay: boolean;
  busy: boolean;
  onEnableSystemVoice: () => void;
  onConfigureCloud: () => void;
}) {
  return (
    <div className={`${s.card} ${f.emptyState}`}>
      <span className={s.iconTile}>
        <Icon icon={Mic01Icon} size={18} />
      </span>
      <strong>还没有配置配音</strong>
      <p className={s.cardDesc}>
        {supportsSystemSay
          ? '可以先一键启用系统免费朗读，或接入豆包、阿里百炼等云端音色。'
          : 'Windows 暂不支持 macOS 系统免费朗读，请接入豆包、阿里百炼等云端音色或本地 MCP 语音。'}
      </p>
      <div className={f.emptyActions}>
        {supportsSystemSay ? (
          <Button size="md" variant="primary" disabled={busy} onClick={onEnableSystemVoice}>
            一键启用系统免费朗读
          </Button>
        ) : (
          <Button
            size="md"
            variant="subtle"
            disabled
            title="系统免费朗读（macOS say）仅 macOS 可用"
          >
            系统免费朗读（仅 macOS 可用）
          </Button>
        )}
        <Button
          size="md"
          variant={supportsSystemSay ? 'subtle' : 'primary'}
          disabled={busy}
          onClick={onConfigureCloud}
        >
          <Icon icon={Add01Icon} size={15} />
          配置云端配音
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
