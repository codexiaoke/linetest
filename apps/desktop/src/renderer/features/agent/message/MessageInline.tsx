import { Fragment, useContext, useState, type ReactNode } from 'react';
import { Copy01Icon, PlayIcon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import { AssetPreviewDialog, ExportVideoDialog, MediaPreview } from './MediaPreview';
import { copyText, MessageContext } from './context';
import { localPath } from './links';
import { referencePattern, timestampSeconds, type MessageTargets } from './targets';
import s from './MessageInline.module.css';

function copyPathAction(target: string, notify?: (text: string) => void) {
  return async () => {
    if (await copyText(target, notify)) notify?.('已复制路径');
  };
}

function FileChip({
  target,
  onPlay,
  playHint,
  children,
}: {
  target: string;
  onPlay?: (() => void) | undefined;
  playHint?: string | undefined;
  children: string;
}) {
  const context = useContext(MessageContext);
  return (
    <Button
      className={s.path}
      data-playable={onPlay ? 'true' : undefined}
      size="xs"
      title={onPlay ? `${playHint ?? '点击播放'}：${target}` : '点击复制路径：' + target}
      onClick={onPlay ?? copyPathAction(target, context?.notify)}
    >
      {onPlay && (
        <span className={s.playGlyph} aria-hidden="true">
          <Icon icon={PlayIcon} size={11} />
        </span>
      )}
      {children}
    </Button>
  );
}

function fileLabel(path: string, name: string, label?: string) {
  if (!label) return path;
  if (label.includes(name)) return label;
  return label + ' · ' + name;
}

const ASSET_PLAY_HINTS: Record<string, string> = {
  audio: '点击试听音频',
  image: '点击查看图片',
  video: '点击播放视频',
};

function resolvePlayHint(
  file: ReturnType<MessageTargets['file']>,
  image?: boolean,
): string | undefined {
  if (file?.exportJobId) return '点击播放成片';
  if (image || !file?.asset) return undefined;
  return ASSET_PLAY_HINTS[file.asset.kind];
}

function FilePreviewDialog({
  file,
  title,
  close,
}: {
  file: NonNullable<ReturnType<MessageTargets['file']>>;
  title: string;
  close: () => void;
}) {
  if (file.exportJobId) {
    return (
      <ExportVideoDialog
        jobId={file.exportJobId}
        title={title}
        reveal={file.reveal}
        close={close}
      />
    );
  }
  if (file.asset) {
    return (
      <AssetPreviewDialog asset={file.asset} title={title} reveal={file.reveal} close={close} />
    );
  }
  return null;
}

function FileActions({
  reveal,
  canCopy,
  target,
  notify,
}: {
  reveal?: (() => void) | undefined;
  canCopy: boolean;
  target: string;
  notify?: ((text: string) => void) | undefined;
}) {
  if (!reveal && !canCopy) return null;
  return (
    <span className={s.fileActions} data-copy-skip="">
      {reveal && (
        <Button size="xs" onClick={reveal}>
          在文件夹中显示
        </Button>
      )}
      {canCopy && (
        <Button
          size="xs"
          iconOnly
          variant="ghost"
          className={s.copyPathBtn}
          aria-label="复制文件路径"
          title={'复制路径：' + target}
          onClick={copyPathAction(target, notify)}
        >
          <Icon icon={Copy01Icon} size={12} />
        </Button>
      )}
    </span>
  );
}

/** 已导出成片和已登记音视频/图片点击直接在应用内弹窗播放；其余路径保留复制入口。 */
export function MessageFile({
  path,
  label,
  image,
}: {
  path: string;
  label?: string;
  image?: boolean;
}) {
  const context = useContext(MessageContext);
  const [dialogOpen, setDialogOpen] = useState(false);
  const file = context?.targets?.file(path);
  const target = file?.path ?? path;
  const name = target.split(/[\\/]/).at(-1) || target;
  const playHint = resolvePlayHint(file, image);

  return (
    <span className={image ? s.resource : s.inline} data-chat-path={target}>
      <FileChip
        target={target}
        onPlay={playHint ? () => setDialogOpen(true) : undefined}
        playHint={playHint}
      >
        {fileLabel(path, name, label)}
      </FileChip>
      <MediaPreview asset={file?.asset} inline={Boolean(image)} />
      <FileActions
        reveal={file?.reveal}
        canCopy={Boolean(playHint)}
        target={target}
        notify={context?.notify}
      />
      {dialogOpen && file && (
        <FilePreviewDialog file={file} title={name} close={() => setDialogOpen(false)} />
      )}
    </span>
  );
}

function Jump({ children, run, label }: { children: ReactNode; run: () => void; label: string }) {
  return (
    <Button className={s.jump} onClick={run} title={label}>
      {children}
    </Button>
  );
}

/** 仅处理可见文字，链接、代码块、同名片段和超出片长的时间码不触发跳转。 */
export function MessageText({ text, code = false }: { text: string; code?: boolean }) {
  const targets = useContext(MessageContext)?.targets;
  const clip = targets?.clip(text);
  if (code && clip)
    return (
      <Jump label="定位片段" run={clip}>
        {text}
      </Jump>
    );
  if (code && (targets?.file(text) || (/[\\/]/.test(text) && localPath(text)))) {
    return <MessageFile path={text} />;
  }
  if (!targets) return text;
  return linkedText(text, targets);
}
function linkedText(text: string, targets: MessageTargets) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const hit of text.matchAll(referencePattern)) {
    const token = hit[0];
    const title = /^[「《“]/.test(token);
    if (title && targets.file(token.slice(1, -1))) {
      parts.push(
        text.slice(cursor, hit.index),
        <MessageFile key={hit.index} path={token.slice(1, -1)} />,
      );
      cursor = hit.index + token.length;
      continue;
    }
    const run = title ? targets.clip(token.slice(1, -1)) : targets.time(timestampSeconds(token));
    if (run) {
      parts.push(
        text.slice(cursor, hit.index),
        <Jump key={hit.index} run={run} label={title ? '定位片段' : '跳到此处'}>
          {token}
        </Jump>,
      );
      cursor = hit.index + token.length;
    }
  }
  if (!cursor) return text;
  return (
    <Fragment>
      {parts}
      {text.slice(cursor)}
    </Fragment>
  );
}
