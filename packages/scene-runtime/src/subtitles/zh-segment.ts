const ZH_WORD_SEGMENTER = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const MAX_ZH_WORD_ATOM_LEN = 6;
/** 高频单字虚词/介词，可作为自然切分点，不与相邻未知单字强行粘合。 */
const ZH_STANDALONE_PARTICLE_RE = /^[的了是在就也都还不把被给让从到跟和与或用看点进找查关开]$/u;
/** 常见构词单字尾缀（如“朋友+圈”“手机+号”“银行+卡”），粘附到前一词避免尾字孤悬。 */
const ZH_BOUND_SUFFIX_RE = /^[圈号表卡群页款费键锁盾人者版器率度量值]$/u;

export interface HanWordUnit {
  readonly text: string;
  readonly offset: number;
}

function shouldBindHanUnit(prev: HanWordUnit | undefined, cur: HanWordUnit): boolean {
  if (!prev || cur.text.length !== 1 || ZH_STANDALONE_PARTICLE_RE.test(prev.text)) return false;
  if (ZH_BOUND_SUFFIX_RE.test(cur.text) && prev.text.length < MAX_ZH_WORD_ATOM_LEN) return true;
  // 相邻两个非虚词单字通常是未登录现代新词（如“微+信”“续+费”“扣+费”），合成双字原子避免拦腰切断。
  return prev.text.length === 1 && !ZH_STANDALONE_PARTICLE_RE.test(cur.text);
}

/** 将连续汉字片段按中文词边界切分并合并未登录双字词与构词尾缀，避免竖屏字幕拦腰截断。 */
export function segmentHanWords(run: string): HanWordUnit[] {
  const parts = [...ZH_WORD_SEGMENTER.segment(run)].flatMap((part) => {
    const chars = [...part.segment];
    if (chars.length <= MAX_ZH_WORD_ATOM_LEN) return [{ text: part.segment, offset: part.index }];
    let pos = part.index;
    return chars.map((ch) => {
      const item = { text: ch, offset: pos };
      pos += ch.length;
      return item;
    });
  });
  const merged: HanWordUnit[] = [];
  for (const cur of parts) {
    const prev = merged.at(-1);
    if (shouldBindHanUnit(prev, cur) && prev) {
      merged[merged.length - 1] = { text: prev.text + cur.text, offset: prev.offset };
    } else {
      merged.push(cur);
    }
  }
  return merged;
}
