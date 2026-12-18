const requestStart = /^(?:(?:请)?帮我|请|我想要?|我要|给我|把|将)\s*/u;
const creationVerb =
  /^(?:(?:制作|创作|生成|剪辑|做|剪|拍|出)(?:一?[条个部段支]|(?=主题|标题|《|「))|一个视频标题是)\s*/u;

/** 优先使用明确给出的片名，普通描述截到短句，避免在表情字符中间断开。 */
export function deriveWorkTitle(title: string, prompt: string): string {
  if (title.trim()) return title.trim();
  const line = prompt.trim().split(/[\r\n]/u, 1)[0] ?? '';
  const named = line.match(/《([^》]+)》|「([^」]+)」/u);
  const subject = line
    .replace(requestStart, '')
    .replace(creationVerb, '')
    .replace(/^(?:标题|主题)(?:是|为)?[：:\s]*/u, '');
  const sentence = subject.split(/[。！？!?，,；;]/u).find((part) => part.trim());
  const picked = named?.[1] ?? named?.[2] ?? sentence ?? line;
  return Array.from(picked.trim()).slice(0, 24).join('').trim() || '未命名作品';
}

/** 仅为旧版首句截断产生的标题生成显示名，不重命名磁盘上的作品。 */
export function recentWorkTitle(title: string): string {
  if (title.length < 17 || title.length > 18 || !creationVerb.test(title)) return title;
  const compact = deriveWorkTitle('', title)
    .replace(/^[《「]/u, '')
    .trim();
  return compact || title;
}
