import { memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Copy01Icon, TextWrapIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import { MessageFile, MessageText } from '../message/MessageInline';
import { MessageActions } from '../message/MessageActions';
import { copyText, MessageContext } from '../message/context';
import { createMarkdownParser, type BlockNode, type InlineNode } from './markdown-parser';
import s from './ChatMarkdown.module.css';

function CodeBlock({ language, code }: { language: string; code: string }) {
  const context = useContext(MessageContext);
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(true);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <div className={s.codeblock} data-wrap={wrapped ? 'true' : 'false'}>
      <div className={s.codeHeader} data-copy-skip="">
        <span className={s.codeLang}>{language || 'text'}</span>
        <div className={s.codeActions}>
          <Button
            iconOnly
            size="xs"
            className={s.codeBtn}
            aria-label={wrapped ? '关闭自动换行' : '开启自动换行'}
            aria-pressed={wrapped}
            title={wrapped ? '关闭自动换行' : '开启自动换行'}
            onClick={() => setWrapped((v) => !v)}
          >
            <Icon icon={TextWrapIcon} size={12} />
          </Button>
          <Button
            iconOnly
            size="xs"
            className={s.codeBtn}
            aria-label="复制代码块"
            title={copied ? '已复制' : '复制代码'}
            onClick={() => {
              void copyText(code, context?.notify).then(setCopied);
            }}
          >
            <Icon icon={copied ? Tick02Icon : Copy01Icon} size={12} />
          </Button>
        </div>
      </div>
      <pre className={s.codePre}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(
  nodes: readonly InlineNode[],
  prefix: string,
  onOpenLink?: (url: string) => void,
  inLink = false,
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = prefix + '-' + index;
    if (inLink) {
      if (node.type === 'text') return node.text;
      if (node.type === 'path') return node.label || node.path;
      if (node.type === 'code')
        return (
          <code key={key} className={s.inlineCode}>
            {node.code}
          </code>
        );
      if (node.type === 'link') return renderInline(node.children, key, onOpenLink, true);
    }
    switch (node.type) {
      case 'text':
        return <MessageText key={key} text={node.text} />;
      case 'br':
        return <br key={key} />;
      case 'code':
        return (
          <code key={key} className={s.inlineCode}>
            <MessageText text={node.code} code />
          </code>
        );
      case 'path':
        return <MessageFile key={key} {...node} />;
      case 'strong':
        return <strong key={key}>{renderInline(node.children, key, onOpenLink, inLink)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(node.children, key, onOpenLink, inLink)}</em>;
      case 'del':
        return <del key={key}>{renderInline(node.children, key, onOpenLink, inLink)}</del>;
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            title={node.href}
            target="_blank"
            rel="noreferrer noopener"
            onClick={(e) => {
              if (!onOpenLink) return;
              e.preventDefault();
              onOpenLink(node.href);
            }}
          >
            {renderInline(node.children, key, onOpenLink, true)}
          </a>
        );
    }
  });
}

function renderHeading(
  block: Extract<BlockNode, { type: 'heading' }>,
  key: string,
  onOpenLink?: (url: string) => void,
): ReactNode {
  const Tag = `h${block.level}` as const;
  return <Tag key={key}>{renderInline(block.children, key, onOpenLink)}</Tag>;
}

function renderTable(
  block: Extract<BlockNode, { type: 'table' }>,
  key: string,
  onOpenLink?: (url: string) => void,
): ReactNode {
  return (
    <div key={key} className={s.tableWrap} data-source={block.source}>
      <table>
        <thead>
          <tr>
            {block.header.map((cell, ci) => (
              <th key={key + '-h-' + ci} style={{ textAlign: block.alignments[ci] ?? undefined }}>
                {renderInline(cell, key + '-h-' + ci, onOpenLink)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, ri) => (
            <tr key={key + '-r-' + ri}>
              {row.map((cell, ci) => (
                <td
                  key={key + '-c-' + ri + '-' + ci}
                  style={{ textAlign: block.alignments[ci] ?? undefined }}
                >
                  {renderInline(cell, key + '-c-' + ri + '-' + ci, onOpenLink)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderList(
  block: Extract<BlockNode, { type: 'list' }>,
  key: string,
  onOpenLink?: (url: string) => void,
): ReactNode {
  const Tag = block.ordered ? 'ol' : 'ul';
  return (
    <Tag key={key} start={block.ordered && block.start !== 1 ? block.start : undefined}>
      {block.items.map((item, idx) => {
        const itemKey = key + '-li-' + idx;
        const firstBlock = item.blocks[0];
        const content =
          item.blocks.length === 1 && firstBlock?.type === 'paragraph'
            ? renderInline(firstBlock.children, itemKey, onOpenLink)
            : item.blocks.map((child, ci) => renderBlock(child, itemKey + '-' + ci, onOpenLink));
        return (
          <li key={itemKey} className={item.checked !== undefined ? s.taskItem : undefined}>
            {item.checked !== undefined && (
              <span
                className={s.taskBox}
                data-checked={item.checked || undefined}
                aria-hidden="true"
              >
                {item.checked ? '✓' : ''}
              </span>
            )}
            {content}
          </li>
        );
      })}
    </Tag>
  );
}

function renderBlock(block: BlockNode, key: string, onOpenLink?: (url: string) => void): ReactNode {
  switch (block.type) {
    case 'heading':
      return renderHeading(block, key, onOpenLink);
    case 'paragraph':
      return <p key={key}>{renderInline(block.children, key, onOpenLink)}</p>;
    case 'code':
      return <CodeBlock key={key} language={block.language} code={block.code} />;
    case 'blockquote':
      return (
        <blockquote key={key}>
          {block.blocks.map((child, idx) => renderBlock(child, key + '-q-' + idx, onOpenLink))}
        </blockquote>
      );
    case 'hr':
      return <hr key={key} />;
    case 'table':
      return renderTable(block, key, onOpenLink);
    case 'list':
      return renderList(block, key, onOpenLink);
  }
}

const MessageBlock = memo(function MessageBlock({
  block,
  onOpenLink,
}: {
  block: BlockNode;
  onOpenLink: ((url: string) => void) | undefined;
}) {
  return renderBlock(block, 'block', onOpenLink);
});

/** 参考 T3 Code 的 ChatMarkdown 排版：支持标题、嵌套列表、行内代码、可复制路径芯片、可点击外链、围栏代码块与表格。 */
export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  variant = 'prose',
  onOpenLink,
}: {
  text: string;
  variant?: 'prose' | 'bubble' | 'muted';
  onOpenLink?: ((url: string) => void) | undefined;
}) {
  const parse = useMemo(createMarkdownParser, []);
  const blocks = useMemo(() => parse(text), [parse, text]);
  return (
    <MessageActions variant={variant} text={text}>
      {blocks.map((block, index) => (
        <MessageBlock key={index} block={block} onOpenLink={onOpenLink} />
      ))}
    </MessageActions>
  );
});
