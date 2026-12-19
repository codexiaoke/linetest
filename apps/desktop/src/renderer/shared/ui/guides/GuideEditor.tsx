import { useRef, useState } from 'react';
import type { LibraryGuide } from '@linetest/contracts';
import type { Send } from '../../model/workbench-view';
import { Button } from '../controls/Button';
import { FieldLabel, TextArea, TextField } from '../controls/Field';
import { Disclosure } from '../overlays/Disclosure';
import { GuideMedia, type GuideMediaDraft } from './GuideMedia';
import s from './GuidePicker.module.css';

function guideSummary(body: string) {
  const compact = body.trim().replace(/\s+/gu, ' ');
  return Array.from(compact).slice(0, 80).join('');
}

/** 一句自然语言即可保存，其他字段只用于在个人库中辨认模板。 */
export function GuideEditor({
  item,
  send,
  back,
  cancel,
  choose,
  manage,
}: {
  manage: boolean;
  item: LibraryGuide | undefined;
  send: Send;
  back: () => void;
  cancel: () => void;
  choose: (item: LibraryGuide) => Promise<boolean>;
}) {
  const copying = item?.builtin;
  const [body, setBody] = useState(item?.body ?? '');
  const [name, setName] = useState(() =>
    copying ? item.name.slice(0, 55) + ' · 副本' : (item?.name ?? ''),
  );
  // 自动摘录的简介随正文更新，手写的简介保留。
  const [description, setDescription] = useState(() =>
    item && item.description !== guideSummary(item.body) ? item.description : '',
  );
  const [media, setMedia] = useState<GuideMediaDraft>({ cover: item?.cover });
  const { cover, preview } = media;
  const [busy, setBusy] = useState(false);
  async function save(use: boolean) {
    if (busy || !body.trim()) return;
    const summary = guideSummary(body);
    const first = summary.split(/[。！？；，,.!?]/u).find((part) => part.trim()) ?? summary;
    const existingId = copying ? undefined : item?.id;
    const guide: LibraryGuide = {
      id: existingId ?? crypto.randomUUID(),
      name: name.trim() || Array.from(first.trim()).slice(0, 18).join(''),
      description: description.trim() || summary,
      body: body.trim(),
      ...(item?.design && { design: item.design }),
      ...(cover && { cover }),
    };
    setBusy(true);
    try {
      const saved = await send({
        type: 'save_creative_guide',
        guide,
        create: !existingId,
        preview,
      });
      if (!saved) return;
      if (use && !(await choose(guide))) return;
      back();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={s.stack}>
      {copying && <small>已复制指导和封面。示例视频保留在原模板中。</small>}
      <GuidePrompt value={body} change={setBody} />
      <Disclosure title="名称、简介、封面和预览（选填）" defaultOpen={!!item}>
        <div className={s.stack}>
          <FieldLabel>
            模板名称
            <TextField
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              placeholder="留空时从正文取名"
            />
          </FieldLabel>
          <FieldLabel>
            简介
            <TextField
              value={description}
              maxLength={240}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={guideSummary(body) || '适合什么样的视频？'}
            />
          </FieldLabel>
          <GuideMedia
            draft={media}
            change={setMedia}
            busy={setBusy}
            hasVideo={!copying && item?.previewRevision !== undefined}
          />
        </div>
      </Disclosure>
      <div className={s.actions}>
        <Button onClick={cancel} disabled={busy}>
          返回
        </Button>
        {manage && (
          <Button className={s.right} onClick={() => save(false)} disabled={busy || !body.trim()}>
            仅保存
          </Button>
        )}
        <Button
          className={manage ? undefined : s.right}
          size="md"
          variant="primary"
          onClick={() => save(true)}
          disabled={busy || !body.trim()}
        >
          保存并使用
        </Button>
      </div>
    </div>
  );
}

/** 提示仅在光标处插入可修改的文字，不给模板增加结构或必填字段。 */
function GuidePrompt({ value, change }: { value: string; change: (text: string) => void }) {
  const input = useRef<HTMLTextAreaElement>(null);
  function insert(topic: string) {
    const field = input.current;
    if (!field) return;
    const start = field.selectionStart;
    const prefix = value.slice(0, start);
    const hint = (prefix && !prefix.endsWith('\n') ? '\n' : '') + topic + '：';
    const next = prefix + hint + value.slice(field.selectionEnd);
    if (next.length > field.maxLength) return;
    change(next);
    field.focus();
    const caret = start + hint.length;
    requestAnimationFrame(() => field.setSelectionRange(caret, caret));
  }
  return (
    <div className={s.prompt}>
      <FieldLabel>
        想让导演怎么拍、怎么剪？
        <TextArea
          ref={input}
          autoFocus
          rows={4}
          value={value}
          maxLength={4000}
          onChange={(e) => change(e.target.value)}
          placeholder="比如，多用缓慢推进的镜头，保留环境声，旁白像朋友聊天。"
        />
      </FieldLabel>
      <div className={s.hints} role="group" aria-label="写作提示">
        {['节奏', '镜头', '旁白语气', '音乐', '字幕'].map((topic) => (
          <Button key={topic} onClick={() => insert(topic)}>
            {topic}
          </Button>
        ))}
      </div>
    </div>
  );
}
