/** 空白新建作品时使用的占位标题。 */
export const UNTITLED_WORK_TITLE = '未命名作品';

const requestStart = /^(?:((?:请)?(?:帮|给)我们?)|请|我想要?|我要|把|将)\s*/u;
const creationVerb =
  /^(?:(?:制作|创作|生成|剪辑|做|剪|拍|出)(?:一?[条个部段支张]|(?=主题|标题|《|「))|一个视频标题是)\s*/u;
const stylePrefix = /^\[成片风格\] [^\r\n]*[\r\n]+/u;
const steerPrefix = /^\[插话\] /u;
const untitledDirPattern = /^未命名作品(?:-\d+)?$/u;

/** 判断目录名是否为默认作品库为「空白创建」生成的占位名（`未命名作品` 或 `未命名作品-2` 等）。 */
export function isUntitledWorkDirName(name: string): boolean {
  return untitledDirPattern.test(name);
}

function promptSubject(line: string) {
  // “给我们周末的市集做张海报”里的主题在动词前，后面的制作要求只交给导演。
  const prefix = line.match(requestStart);
  const request = line.slice(prefix?.[0].length ?? 0);
  const topic =
    prefix?.[1] && request.match(/^([^。！？!?，,；;]+?)(?:做|制作|拍|剪)一?[张条部支]/u);
  const subject = request
    .replace(creationVerb, '')
    .replace(/^(?:标题|主题)(?:是|为)?[：:\s]*/u, '');
  const sentence = subject.split(/[。！？!?，,；;]/u).find((part) => part.trim());
  return topic?.[1] ?? sentence ?? line;
}

/** 只有手填名称和实际取自书名号的片名归用户，主题和普通短句都只是临时标题。 */
export function deriveWorkTitle(
  title: string,
  prompt: string,
): { title: string; titleSource: 'user' | 'prompt' } {
  if (title.trim()) return { title: title.trim(), titleSource: 'user' };
  const cleaned = prompt.replace(stylePrefix, '').replace(steerPrefix, '');
  const line = cleaned.trim().split(/[\r\n]/u, 1)[0] ?? '';
  const named = line.match(/《([^》]+)》|「([^」]+)」/u);
  const picked = named?.[1] ?? named?.[2] ?? promptSubject(line);
  const derived = Array.from(picked.trim()).slice(0, 24).join('').trim();
  return {
    title: derived || UNTITLED_WORK_TITLE,
    titleSource: named?.[1] && derived ? 'user' : 'prompt',
  };
}
