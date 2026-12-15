import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import hooks from 'eslint-plugin-react-hooks';

const rootDir = fileURLToPath(new URL('.', import.meta.url));
const baselinePath = join(rootDir, 'scripts/architecture-baseline.json');

const deepRelativeImportRule = {
  patterns: [
    {
      group: ['../../../../*'],
      message: '禁止跨越 4 层以上的深层相对路径导入，请经子域公开入口或包名访问。',
    },
  ],
};

function buildBaselineOverrides() {
  if (process.env.LINETEST_IGNORE_BASELINE === '1' || !existsSync(baselinePath)) return [];
  const raw = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const entries = Object.entries(raw.eslint ?? {});
  return entries.map(([file, caps]) => {
    const rules = {};
    if (typeof caps.maxLines === 'number') {
      rules['max-lines'] = [
        'error',
        { max: caps.maxLines, skipBlankLines: true, skipComments: true },
      ];
    }
    if (typeof caps.maxLinesPerFunction === 'number') {
      rules['max-lines-per-function'] = [
        'error',
        { max: caps.maxLinesPerFunction, skipBlankLines: true, skipComments: true, IIFEs: true },
      ];
    }
    if (typeof caps.complexity === 'number') rules.complexity = ['error', { max: caps.complexity }];
    if (typeof caps.maxDepth === 'number') rules['max-depth'] = ['error', caps.maxDepth];
    if (typeof caps.maxParams === 'number') rules['max-params'] = ['error', caps.maxParams];
    if (caps.allowDeepRelativeImport) rules['no-restricted-imports'] = 'off';
    return { files: [file], rules };
  });
}

const rendererControls = [
  {
    selector:
      'JSXOpeningElement[name.name=/^(select|option|optgroup|progress|meter|details|summary|dialog)$/]',
    message: '渲染层统一使用 shared/ui 的自研控件。',
  },
  ...['value.value', 'value.expression.value', 'value.expression.quasis.0.value.cooked'].map(
    (path) => ({
      selector:
        'JSXOpeningElement[name.name="input"] > JSXAttribute[name.name="type"][' +
        path +
        '=/^(range|checkbox|radio|color|date)$/]',
      message: '请使用 shared/ui 的滑块、开关或相应自研控件。',
    }),
  ),
];

const sceneRuntimeDeterminism = [
  {
    selector:
      'MemberExpression[object.name="Math"][property.name="random"], MemberExpression[object.name="Math"][computed=true][property.value="random"]',
    message:
      'scene-runtime 必须保持纯帧确定性，严禁使用 Math.random；请改用基于帧号或固定种子的确定性算法。',
  },
  {
    selector:
      'MemberExpression[object.name="Date"][property.name="now"], MemberExpression[object.name="Date"][computed=true][property.value="now"]',
    message: 'scene-runtime 必须保持纯帧确定性，严禁读取挂钟时间 Date.now。',
  },
  {
    selector: 'NewExpression[callee.name="Date"]',
    message: 'scene-runtime 必须保持纯帧确定性，严禁构造依赖挂钟时间的 new Date。',
  },
  {
    selector:
      'MemberExpression[object.name="performance"][property.name="now"], MemberExpression[object.name="performance"][computed=true][property.value="now"]',
    message: 'scene-runtime 必须保持纯帧确定性，严禁读取单调时钟 performance.now。',
  },
  {
    selector:
      'MemberExpression[object.name="crypto"][property.name="getRandomValues"], MemberExpression[object.name="crypto"][computed=true][property.value="getRandomValues"]',
    message: 'scene-runtime 必须保持纯帧确定性，严禁使用非确定性随机源 crypto.getRandomValues。',
  },
  {
    selector:
      'MemberExpression[object.name="crypto"][property.name="randomUUID"], MemberExpression[object.name="crypto"][computed=true][property.value="randomUUID"]',
    message: 'scene-runtime 必须保持纯帧确定性，严禁使用非确定性标识 crypto.randomUUID。',
  },
];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/coverage/**',
      'website/**',
      // 第三方 wasm-bindgen 自动生成的类型声明，不纳入项目代码复杂度门禁。
      'apps/desktop/resources/composition/rten.d.ts',
      // 场景模板运行时片段通过 ?raw 拼接共享前置函数后由 custom-scene-compiler 编译，并受 SHA-256 快照锁定。
      '**/*.tpl.js',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': hooks },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': true }],
      '@typescript-eslint/no-non-null-assertion': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'max-lines': ['error', { max: 350, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': [
        'error',
        { max: 80, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
      complexity: ['error', { max: 15 }],
      'max-depth': ['error', 3],
      'max-params': ['error', 4],
      'no-restricted-imports': ['error', deepRelativeImportRule],
    },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    rules: {
      'max-lines': ['error', { max: 250, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.tsx'],
    rules: {
      'max-lines-per-function': [
        'error',
        { max: 150, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
      'no-restricted-syntax': ['error', ...rendererControls],
    },
  },
  {
    files: ['packages/scene-runtime/src/**'],
    rules: { 'no-restricted-syntax': ['error', ...sceneRuntimeDeterminism] },
  },
  {
    files: ['apps/desktop/src/renderer/{app,pages,features}/**/*.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...rendererControls,
        {
          selector: 'JSXOpeningElement[name.name=/^(input|textarea)$/]',
          message: '业务界面使用 shared/ui 的 TextField 或 TextArea。',
        },
      ],
    },
  },
  {
    files: ['eslint.config.mjs', 'scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
        performance: 'readonly',
        URL: 'readonly',
      },
    },
    rules: {
      'max-lines': ['error', { max: 350, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': [
        'error',
        { max: 80, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
      complexity: ['error', { max: 15 }],
      'max-depth': ['error', 3],
      'max-params': ['error', 4],
    },
  },
  {
    files: [
      '**/*.test.{ts,tsx}',
      '**/__tests__/**/*.{ts,tsx}',
      'packages/*/tests/**/*.ts',
      'scripts/**/*.test.ts',
    ],
    rules: {
      'max-lines': ['error', { max: 600, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': 'off',
      complexity: ['error', { max: 20 }],
      'max-depth': ['error', 4],
      'max-params': ['error', 5],
      'no-restricted-imports': 'off',
    },
  },
  ...buildBaselineOverrides(),
);
