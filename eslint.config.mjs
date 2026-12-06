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
export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/out/**', '**/coverage/**'] },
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
