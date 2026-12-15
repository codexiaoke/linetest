import {
  boundaryBreakTier,
  collectContentIndices,
  parseHighlightMarkup,
  reconstructHighlightMarkup,
  skipSeparators,
  tokenizePlainText,
  type BreakTier,
  type SubtitleAtom,
  type TextRange,
} from './tokenize.js';

const SECONDARY_TIER_PENALTY: Record<BreakTier, number> = { 0: 0, 1: 2, 2: 8, 3: 20, 4: 60 };

function splitClausesByTier(
  atoms: readonly SubtitleAtom[],
  maxTier: BreakTier,
): TextRange[] | undefined {
  const first = skipSeparators(atoms, 0);
  if (first >= atoms.length) return undefined;
  const clauses: TextRange[] = [];
  let start = first;
  for (let i = first; i < atoms.length; i++) {
    const atom = atoms[i];
    if (!atom || atom.isSpace || atom.isNewline) continue;
    const next = skipSeparators(atoms, i + 1);
    const tier = next >= atoms.length ? 0 : boundaryBreakTier(atoms, i, next);
    if (next >= atoms.length || tier <= maxTier) {
      const head = atoms[start];
      if (head) clauses.push({ start: head.start, end: atom.end });
      start = next;
    }
  }
  return clauses;
}

function buildTargetRatios(pageWeights: readonly number[]): number[] {
  const totalWeight = pageWeights.reduce((sum, w) => sum + w, 0) || 1;
  const ratios: number[] = [];
  let acc = 0;
  for (let i = 0; i < pageWeights.length - 1; i++) {
    acc += pageWeights[i] ?? 1;
    ratios.push(acc / totalWeight);
  }
  return ratios;
}

interface SecondaryDpInput {
  readonly plainLength: number;
  readonly atoms: readonly SubtitleAtom[];
  readonly contentIndices: readonly number[];
  readonly targetRatios: readonly number[];
}

function updateSecondaryRow(
  input: SecondaryDpInput,
  row: {
    readonly k: number;
    readonly count: number;
    readonly prevRow: readonly number[];
    readonly currRow: number[];
    readonly prevChoice: number[];
  },
): void {
  const { plainLength, atoms, contentIndices, targetRatios } = input;
  const { k, count, prevRow, currRow, prevChoice } = row;
  const m = contentIndices.length;
  const targetRatio = targetRatios[k - 1] ?? k / count;
  for (let j = k; j <= m - (count - k); j++) {
    const endAtomIdx = contentIndices[j - 1];
    const nextAtomIdx = contentIndices[j];
    const endAtom = endAtomIdx !== undefined ? atoms[endAtomIdx] : undefined;
    if (endAtomIdx === undefined || nextAtomIdx === undefined || !endAtom) continue;
    const ratio = endAtom.end / Math.max(1, plainLength);
    const tier = boundaryBreakTier(atoms, endAtomIdx, nextAtomIdx);
    const cutCost = Math.abs(ratio - targetRatio) * 100 + SECONDARY_TIER_PENALTY[tier];
    for (let i = k - 1; i < j; i++) {
      const candidate = (prevRow[i] ?? Number.POSITIVE_INFINITY) + cutCost;
      if (candidate < (currRow[j] ?? Number.POSITIVE_INFINITY)) {
        currRow[j] = candidate;
        prevChoice[j] = i;
      }
    }
  }
}

function solveSecondaryCuts(input: SecondaryDpInput, count: number): number[] {
  const m = input.contentIndices.length;
  const dp: number[][] = Array.from({ length: count }, () =>
    new Array<number>(m + 1).fill(Number.POSITIVE_INFINITY),
  );
  const prevSplit: number[][] = Array.from({ length: count }, () =>
    new Array<number>(m + 1).fill(-1),
  );
  if (dp[0]) dp[0][0] = 0;
  for (let k = 1; k < count; k++) {
    const prevRow = dp[k - 1];
    const currRow = dp[k];
    const prevChoice = prevSplit[k];
    if (prevRow && currRow && prevChoice) {
      updateSecondaryRow(input, { k, count, prevRow, currRow, prevChoice });
    }
  }
  let bestLast = count - 1;
  let bestTotal = Number.POSITIVE_INFINITY;
  const lastRow = dp[count - 1];
  for (let j = count - 1; lastRow && j <= m - 1; j++) {
    const val = lastRow[j] ?? Number.POSITIVE_INFINITY;
    if (val < bestTotal) {
      bestTotal = val;
      bestLast = j;
    }
  }
  const cuts = new Array<number>(count + 1).fill(0);
  cuts[count] = m;
  cuts[count - 1] = bestLast;
  for (let k = count - 1; k >= 2; k--) {
    cuts[k - 1] = prevSplit[k]?.[cuts[k] ?? 0] ?? k - 1;
  }
  return cuts;
}

/** 按主字幕的屏数与字数比例同步切分双语副文：标点子句数恰好对齐时直接对齐，否则按比例择优切分。 */
export function splitSecondaryText(
  secondaryText: string,
  pageWeights: readonly number[],
): (string | undefined)[] {
  const count = pageWeights.length;
  if (count <= 0) return [];
  const parsed = parseHighlightMarkup(secondaryText);
  if (!parsed.plain) return new Array<string | undefined>(count).fill(undefined);
  if (count === 1) {
    const text = reconstructHighlightMarkup(
      parsed.plain,
      parsed.highlights,
      0,
      parsed.plain.length,
    );
    return [text || undefined];
  }
  const atoms = tokenizePlainText(parsed.plain);
  const contentIndices = collectContentIndices(atoms);
  if (!contentIndices.length) return new Array<string | undefined>(count).fill(undefined);
  for (const tier of [1, 2] as const) {
    const clauses = splitClausesByTier(atoms, tier);
    if (clauses && clauses.length === count) {
      return clauses.map(
        (c) =>
          reconstructHighlightMarkup(parsed.plain, parsed.highlights, c.start, c.end) || undefined,
      );
    }
  }
  if (contentIndices.length <= count) {
    return Array.from({ length: count }, (_, idx) => {
      const atomIdx = contentIndices[idx];
      const atom = atomIdx !== undefined ? atoms[atomIdx] : undefined;
      if (!atom) return undefined;
      return (
        reconstructHighlightMarkup(parsed.plain, parsed.highlights, atom.start, atom.end) ||
        undefined
      );
    });
  }
  const cuts = solveSecondaryCuts(
    {
      plainLength: parsed.plain.length,
      atoms,
      contentIndices,
      targetRatios: buildTargetRatios(pageWeights),
    },
    count,
  );
  return Array.from({ length: count }, (_, idx) => {
    const firstAtomIdx = contentIndices[cuts[idx] ?? 0];
    const lastAtomIdx = contentIndices[(cuts[idx + 1] ?? contentIndices.length) - 1];
    const head = firstAtomIdx !== undefined ? atoms[firstAtomIdx] : undefined;
    const tail = lastAtomIdx !== undefined ? atoms[lastAtomIdx] : undefined;
    if (!head || !tail) return undefined;
    return (
      reconstructHighlightMarkup(parsed.plain, parsed.highlights, head.start, tail.end) || undefined
    );
  });
}
