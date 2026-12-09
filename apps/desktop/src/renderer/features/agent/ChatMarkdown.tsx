import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Copy01Icon, Tick02Icon, TextWrapIcon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import { parseMarkdown, type BlockNode, type InlineNode } from './markdown-parser';
import s from './ChatMarkdown.module.css';

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(true);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <div className={s.codeblock} data-wrap={wrapped ? 'true' : 'false'}>
      <div className={s.codeHeader}>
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
              void navigator.clipboard?.writeText(code).then(() => setCopied(true));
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

function PathChip({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      className={s.pathChip}
      data-copied={copied || undefined}
      title={copied ? '已复制路径' : `点击复制路径：${path}`}
      onClick={() => {
        void navigator.clipboard?.writeText(path).then(() => setCopied(true));
      }}
    >
      {copied ? '已复制 · ' + path : path}
    </button>
  );
}

function renderInline(
  nodes: readonly InlineNode[],
  prefix: string,
  onOpenLink?: (url: string) => void,
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = prefix + '-' + index;
    switch (node.type) {
      case 'text':
        return <Fragment key={key}>{node.text}</Fragment>;
      case 'br':
        return <br key={key} />;
      case 'code':
        return (
          <code key={key} className={s.inlineCode}>
            {node.code}
          </code>
        );
      case 'path':
        return <PathChip key={key} path={node.path} />;
      case 'strong':
        return <strong key={key}>{renderInline(node.children, key, onOpenLink)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(node.children, key, onOpenLink)}</em>;
      case 'del':
        return <del key={key}>{renderInline(node.children, key, onOpenLink)}</del>;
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
            {renderInline(node.children, key, onOpenLink)}
          </a>
        );
    }
  });
}

function renderBlock(block: BlockNode, key: string, onOpenLink?: (url: string) => void): ReactNode {
  switch (block.type) {
    case 'heading': {
      const children = renderInline(block.children, key, onOpenLink);
      if (block.level === 1) return <h1 key={key}>{children}</h1>;
      if (block.level === 2) return <h2 key={key}>{children}</h2>;
      if (block.level === 3) return <h3 key={key}>{children}</h3>;
      if (block.level === 4) return <h4 key={key}>{children}</h4>;
      if (block.level === 5) return <h5 key={key}>{children}</h5>;
      return <h6 key={key}>{children}</h6>;
    }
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
      return (
        <div key={key} className={s.tableWrap}>
          <table>
            <thead>
              <tr>
                {block.header.map((cell, ci) => (
                  <th
                    key={key + '-h-' + ci}
                    style={{ textAlign: block.alignments[ci] ?? undefined }}
                  >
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
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul';
      return (
        <Tag key={key} start={block.ordered && block.start !== 1 ? block.start : undefined}>
          {block.items.map((item, idx) => {
            const itemKey = key + '-li-' + idx;
            const onlyPara = item.blocks.length === 1 && item.blocks[0]?.type === 'paragraph';
            const content = onlyPara
              ? renderInline(
                  item.blocks[0]?.type === 'paragraph' ? item.blocks[0].children : [],
                  itemKey,
                  onOpenLink,
                )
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
  }
}

/** 参考 T3 Code 的 ChatMarkdown 排版：支持标题、嵌套列表、行内代码、可复制路径芯片、可点击外链、围栏代码块与表格。 */
export function ChatMarkdown({
  text,
  variant = 'prose',
  onOpenLink,
}: {
  text: string;
  variant?: 'prose' | 'bubble' | 'muted';
  onOpenLink?: ((url: string) => void) | undefined;
}) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className={s.markdown} data-variant={variant}>
      {blocks.map((block, index) => renderBlock(block, 'b-' + index, onOpenLink))}
    </div>
  );
}
