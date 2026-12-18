import { useRef, useState } from 'react';
import type { LibraryGuide } from '@linetest/contracts';
import type { Send } from '../../model/workbench-view';
import { Button } from '../controls/Button';
import { FieldLabel, TextArea, TextField } from '../controls/Field';
import { Disclosure } from '../overlays/Disclosure';
import s from './GuidePicker.module.css';

/** 只传递重新编码的小图，原始图片、元数据和文件路径不离开选择器。 */
async function thumbnail(file: File) {
  if (file.size > 16 * 1024 * 1024) throw new Error('图片过大');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 144;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('缩略图生成失败');
    const scale = Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height);
    const w = bitmap.width * scale,
      h = bitmap.height * scale;
    ctx.drawImage(bitmap, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    bitmap.close();
  }
}

function GuideCover({
  cover,
  onChange,
  busy,
}: {
  cover: string | undefined;
  onChange: (next?: string) => void;
  busy: (value: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState(false);
  const [reading, setReading] = useState(false);
  async function pick(file: File) {
    setReading(true);
    busy(true);
    setError(false);
    try {
      onChange(await thumbnail(file));
    } catch {
      setError(true);
    } finally {
      setReading(false);
      busy(false);
    }
  }
  return (
    <>
      <div className={s.actions}>
        {cover && <img className={s.thumb} src={cover} alt="模板封面" />}
        <input
          ref={ref}
          hidden
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void pick(file);
          }}
        />
        <Button variant="subtle" disabled={reading} onClick={() => ref.current?.click()}>
          {cover ? '更换封面' : '添加封面'}
        </Button>
        {cover && (
          <Button disabled={reading} onClick={() => onChange()}>
            移除封面
          </Button>
        )}
      </div>
      {error && <span role="alert">无法读取图片，请选用 16 MB 以内的 JPG、PNG 或 WebP。</span>}
    </>
  );
}

function guideSummary(body: string) {
  const compact = body.trim().replace(/\s+/gu, ' ');
  return Array.from(compact).slice(0, 80).join('');
}

/** 一句自然语言即可保存，其他字段只用于在个人库中辨认模板。 */
export function GuideEditor({
  item,
  send,
  back,
  choose,
  manage,
}: {
  manage: boolean;
  item: LibraryGuide | undefined;
  send: Send;
  back: () => void;
  choose: (item: LibraryGuide) => Promise<boolean>;
}) {
  const [body, setBody] = useState(item?.body ?? '');
  const [name, setName] = useState(item?.name ?? '');
  // 自动摘录的简介随正文更新，手写的简介保留。
  const [description, setDescription] = useState(() =>
    item && item.description !== guideSummary(item.body) ? item.description : '',
  );
  const [cover, setCover] = useState(item?.cover);
  const [busy, setBusy] = useState(false);
  async function save(use: boolean) {
    if (busy || !body.trim()) return;
    const summary = guideSummary(body);
    const first = summary.split(/[。！？；，,.!?]/u).find((part) => part.trim()) ?? summary;
    const guide: LibraryGuide = {
      id: item?.id ?? crypto.randomUUID(),
      name: name.trim() || Array.from(first.trim()).slice(0, 18).join(''),
      description: description.trim() || summary,
      body: body.trim(),
      ...(cover && { cover }),
    };
    setBusy(true);
    try {
      if (!(await send({ type: 'save_creative_guide', guide, create: !item }))) return;
      if (use) await choose(guide);
      back();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={s.stack}>
      <GuidePrompt value={body} change={setBody} />
      <Disclosure title="名称、简介和封面（选填）" defaultOpen={!!item}>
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
          <GuideCover cover={cover} onChange={setCover} busy={setBusy} />
        </div>
      </Disclosure>
      <div className={s.actions}>
        <Button onClick={back} disabled={busy}>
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
