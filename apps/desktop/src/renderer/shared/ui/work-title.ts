const requestStart = /^(?:((?:请)?(?:帮|给)我们?)|请|我想要?|我要|把|将)\s*/u;
const creationVerb =
  /^(?:(?:制作|创作|生成|剪辑|做|剪|拍|出)(?:一?[条个部段支张]|(?=主题|标题|《|「))|一个视频标题是)\s*/u;

/** 优先使用明确给出的片名，普通描述截到短句，避免在表情字符中间断开。 */
export function deriveWorkTitle(title: string, prompt: string): string {
  if (title.trim()) return title.trim();
  const line = prompt.trim().split(/[\r\n]/u, 1)[0] ?? '';
  const named = line.match(/《([^》]+)》|「([^」]+)」/u);
  // “给我们周末的市集做张海报”里的主题在动词前，后面的制作要求只交给导演。
  const prefix = line.match(requestStart);
  const request = line.slice(prefix?.[0].length ?? 0);
  const topic =
    prefix?.[1] && request.match(/^([^。！？!?，,；;]+?)(?:做|制作|拍|剪)一?[张条部支]/u);
  const subject = request
    .replace(creationVerb, '')
    .replace(/^(?:标题|主题)(?:是|为)?[：:\s]*/u, '');
  const sentence = subject.split(/[。！？!?，,；;]/u).find((part) => part.trim());
  const picked = named?.[1] ?? named?.[2] ?? topic?.[1] ?? sentence ?? line;
  return Array.from(picked.trim()).slice(0, 24).join('').trim() || '未命名作品';
}
