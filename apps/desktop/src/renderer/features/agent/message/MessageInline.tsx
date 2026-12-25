import { Fragment, useContext, type ReactNode } from 'react';
import { MediaPreview } from './MediaPreview';
import { Button } from '../../../shared/ui';
import { copyText, MessageContext } from './context';
import { referencePattern, timestampSeconds, type MessageTargets } from './targets';
import { localPath } from './links';
import s from './MessageInline.module.css';

function FileChip({ target, children }: { target: string; children: string }) {
  const context = useContext(MessageContext);
  return (
    <Button
      className={s.path}
      size="xs"
      title={'点击复制路径：' + target}
      onClick={async () => {
        if (await copyText(target, context?.notify)) context?.notify('已复制路径');
      }}
    >
      {children}
    </Button>
  );
}

function fileLabel(path: string, name: string, label?: string) {
  if (!label) return path;
  if (label.includes(name)) return label;
  return label + ' · ' + name;
}

/** 未登记路径也保留完整文件名和复制入口，绝不要求渲染器直接读取本机文件。 */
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
  const file = context?.targets?.file(path);
  const target = file?.path ?? path;
  const asset = file?.asset;
  const name = target.split(/[\\/]/).at(-1) || target;

  return (
    <span className={image ? s.resource : s.inline} data-chat-path={target}>
      <FileChip target={target}>{fileLabel(path, name, label)}</FileChip>
      <MediaPreview asset={asset} inline={Boolean(image)} />
      {file?.reveal ? (
        <Button size="xs" data-copy-skip="" onClick={file.reveal}>
          在文件夹中显示
        </Button>
      ) : null}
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
