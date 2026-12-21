#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * 允许的 Conventional Commits 类型。
 * 统一用于本地 `.githooks/commit-msg` 与 GitHub PR 标题检查，保证两处口径一致。
 */
export const ALLOWED_TYPES = Object.freeze([
  'feat',
  'fix',
  'docs',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'style',
  'revert',
]);

/** 常见推荐作用域（不强制枚举，供错误提示与文档参考） */
export const RECOMMENDED_SCOPES = Object.freeze([
  'desktop',
  'core',
  'scene',
  'contracts',
  'plugin-sdk',
  'director',
  'skills',
  'audio',
  'speech',
  'asr',
  'export',
  'docs',
  'release',
  'deps',
]);

const HEADER_MAX_LENGTH = 120;
const SUBJECT_MIN_LENGTH = 2;
const SUBJECT_MAX_LENGTH = 100;

const HEADER_PATTERN =
  /^([a-z]+)(?:\(([a-z0-9][a-z0-9._/-]*(?:,[a-z0-9][a-z0-9._/-]*)*)\))?(!)?:\s(.+)$/;

// 提交信息与 PR 标题必须全英文：汉字、假名、谚文与全角标点一律拒绝，正文也不例外。
const NON_ENGLISH_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;

// 提交里不署 AI 工具的名：拒绝 AI 合著者署名行与「由某工具生成」落款。
// 只看署名与落款的写法，正文里正常提到 Codex 等导演接入功能不受影响。
const AI_TOOL_NAMES =
  'claude|anthropic|codex|openai|chatgpt|gpt-?\\d*|gemini|copilot|cursor|antigravity';
const AI_ATTRIBUTION_PATTERNS = [
  new RegExp(
    `^\\s*co-authored-by:.*(?:\\b(?:${AI_TOOL_NAMES})\\b|noreply@(?:anthropic|openai|google)\\.com)`,
    'i',
  ),
  new RegExp(`generated\\s+(?:with|by|using)\\b.*\\b(?:${AI_TOOL_NAMES})\\b`, 'i'),
];

const GIT_GENERATED_PATTERNS = [
  /^Merge\s+(?:branch|pull request|remote-tracking branch|tag)\b/,
  /^Merge\s+.+\s+into\s+.+/,
  /^Revert\s+"[^"]+"/,
  /^(?:fixup|squash|amend)!\s+\S/,
];

const PLACEHOLDER_SUBJECTS = new Set([
  'wip',
  'tmp',
  'temp',
  'test',
  'fix',
  'update',
  'updates',
  'change',
  'changes',
  'misc',
  'asdf',
  '123',
]);

/**
 * 去除 Git 提交模板中的注释行与 `--verbose` 裁剪线后的 diff 内容。
 */
export function stripGitCommitNoise(raw) {
  const normalized = raw.replace(/\r\n/g, '\n');
  const scissorIndex = normalized.search(/^# -+ >8 -+$/m);
  const withoutDiff = scissorIndex === -1 ? normalized : normalized.slice(0, scissorIndex);
  return withoutDiff
    .split('\n')
    .filter((line) => !line.startsWith('#'))
    .join('\n')
    .trim();
}

function collectHeaderFormatErrors(header, lines, mode) {
  const errors = [];
  if (mode === 'commit' && lines.length > 1 && (lines[1] ?? '').trim() !== '') {
    errors.push(
      'Leave a blank line between the header and body. / 标题行与正文之间必须保留一个空行。',
    );
  }
  if (/^[a-z]+(?:\([^)]*\))?!?：/.test(header)) {
    errors.push(
      'Use an ASCII colon followed by a space (": "), not a full-width colon ("："). / 请使用半角冒号加空格（": "），不要使用全角冒号（"："）。',
    );
  }
  if (header.length > HEADER_MAX_LENGTH) {
    errors.push(
      `Header must be at most ${HEADER_MAX_LENGTH} characters (got ${header.length}). / 标题行长度不能超过 ${HEADER_MAX_LENGTH} 个字符（当前 ${header.length}）。`,
    );
  }
  return errors;
}

function collectSubjectErrors(type, subject, errors) {
  if (!ALLOWED_TYPES.includes(type)) {
    errors.push(
      `Unsupported type "${type}". Allowed: ${ALLOWED_TYPES.join(', ')}. / 不支持的类型 "${type}"，允许值：${ALLOWED_TYPES.join(', ')}。`,
    );
  }
  if (subject.length < SUBJECT_MIN_LENGTH) {
    errors.push(
      `Subject is too short (min ${SUBJECT_MIN_LENGTH} chars). / 描述过短（至少 ${SUBJECT_MIN_LENGTH} 个字符）。`,
    );
  } else if (subject.length > SUBJECT_MAX_LENGTH) {
    errors.push(
      `Subject is too long (max ${SUBJECT_MAX_LENGTH} chars, got ${subject.length}). / 描述过长（最多 ${SUBJECT_MAX_LENGTH} 个字符，当前 ${subject.length}）。`,
    );
  }
  if (/[.。]$/.test(subject)) {
    errors.push('Do not end the subject with a period. / 描述末尾不要加句号。');
  }
  if (PLACEHOLDER_SUBJECTS.has(subject.toLowerCase())) {
    errors.push(
      `Subject "${subject}" is too vague; describe what changed and why. / 描述 "${subject}" 过于笼统，请说明具体改了什么。`,
    );
  }
}

/** 逐行查找非英文内容，报出第一处，方便作者定位到具体哪一行要改。 */
function collectLanguageErrors(lines, mode, errors) {
  const nonEnglish = lines.find((line) => NON_ENGLISH_PATTERN.test(line));
  if (nonEnglish === undefined) return;
  const label = mode === 'pr-title' ? 'PR title' : 'commit message';
  const labelZh = mode === 'pr-title' ? 'PR 标题' : '提交信息（含正文）';
  errors.push(
    `Write the ${label} in English only, including the body; found: "${nonEnglish.trim()}". / ${labelZh}必须全部用英文，出现非英文内容的行："${nonEnglish.trim()}"。`,
  );
}

/** 报出第一处 AI 署名或落款，提示作者整行删掉。 */
function collectAttributionErrors(lines, errors) {
  const attribution = lines.find((line) =>
    AI_ATTRIBUTION_PATTERNS.some((pattern) => pattern.test(line)),
  );
  if (attribution === undefined) return;
  errors.push(
    `Remove AI tool attribution such as Co-Authored-By or "Generated with" lines; found: "${attribution.trim()}". / 提交里不要署 AI 工具的名，请删掉这一行："${attribution.trim()}"。`,
  );
}

/**
 * 校验单条提交信息或 PR 标题是否符合 Conventional Commits 约定。
 */
export function validateCommitMessage(raw, options = {}) {
  const mode = options.mode === 'pr-title' ? 'pr-title' : 'commit';
  const cleaned =
    mode === 'pr-title' ? raw.replace(/\r\n/g, '\n').trim() : stripGitCommitNoise(raw);
  if (!cleaned) {
    return {
      ok: false,
      errors: [
        mode === 'pr-title'
          ? 'PR title cannot be empty. / PR 标题不能为空。'
          : 'Commit message cannot be empty. / 提交信息不能为空。',
      ],
    };
  }
  const lines = cleaned.split('\n');
  const header = (lines[0] ?? '').trim();
  if (mode === 'pr-title' && lines.length > 1) {
    return { ok: false, errors: ['PR title must be a single line. / PR 标题必须为单行。'] };
  }
  if (mode === 'commit' && GIT_GENERATED_PATTERNS.some((pattern) => pattern.test(header))) {
    return { ok: true, errors: [], skipped: true, header };
  }
  const errors = collectHeaderFormatErrors(header, lines, mode);
  collectLanguageErrors(lines, mode, errors);
  collectAttributionErrors(lines, errors);
  const match = HEADER_PATTERN.exec(header);
  if (!match) {
    errors.push(
      'Expected format: "<type>(<scope>): <subject>" (scope is optional, e.g. "feat(director): add cut preview"). / 格式须为 "<type>(<scope>): <subject>"（scope 可选，例如 "feat(director): add cut preview"）。',
    );
    return { ok: false, errors, header };
  }
  const type = match[1] ?? '';
  const scope = match[2];
  const breaking = match[3] === '!';
  const subject = (match[4] ?? '').trim();
  collectSubjectErrors(type, subject, errors);
  if (errors.length > 0) return { ok: false, errors, header };
  return { ok: true, errors: [], header, parsed: { type, scope, breaking, subject } };
}

/**
 * 格式化给开发者看的双语错误提示。
 */
export function formatValidationFailure(result, mode = 'commit') {
  const label = mode === 'pr-title' ? 'PR title' : 'Commit message';
  const lines = [
    `[commit-lint] Invalid ${label}: ${result.header ?? '(empty)'}`,
    ...result.errors.map((err) => `  - ${err}`),
    '',
    'Format / 格式:',
    '  <type>(<scope>): <subject>   (scope optional / scope 可选, English only / 必须全英文)',
    '  No AI attribution lines (Co-Authored-By: Claude/Codex/...) / 不署 AI 工具的名',
    `Allowed types / 允许类型: ${ALLOWED_TYPES.join(', ')}`,
    'Examples / 示例:',
    '  feat(director): add multi-shot plan preview',
    '  fix(export): align narration loudness to -16 LUFS',
    '  docs(readme): clarify macOS and Windows install steps',
  ];
  return lines.join('\n');
}

function runCli(argv) {
  if (argv[0] === '--title') {
    const title = argv[1] ?? process.env.PR_TITLE ?? '';
    const result = validateCommitMessage(title, { mode: 'pr-title' });
    if (!result.ok) {
      console.error(formatValidationFailure(result, 'pr-title'));
      process.exit(1);
    }
    console.log(`[commit-lint] PR title OK: ${result.header}`);
    return;
  }

  const filePath = argv[0];
  if (!filePath) {
    console.error(
      'Usage: node scripts/check-commit-msg.mjs <commit-msg-file> | --title "<pr-title>"',
    );
    process.exit(2);
  }

  const raw = readFileSync(filePath, 'utf8');
  const result = validateCommitMessage(raw, { mode: 'commit' });
  if (!result.ok) {
    console.error(formatValidationFailure(result, 'commit'));
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}
