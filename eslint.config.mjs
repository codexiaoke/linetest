import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import hooks from 'eslint-plugin-react-hooks';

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
  { ignores: ['**/node_modules/**', '**/dist/**', '**/out/**', '**/coverage/**', 'website/**'] },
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
    },
  },
  {
    files: ['packages/scene-runtime/src/**'],
    rules: { 'no-restricted-syntax': ['error', ...sceneRuntimeDeterminism] },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.tsx'],
    rules: { 'no-restricted-syntax': ['error', ...rendererControls] },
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
    files: ['scripts/*.mjs'],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly', performance: 'readonly' },
    },
  },
);
