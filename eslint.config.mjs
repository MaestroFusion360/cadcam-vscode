import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import prettier from 'eslint-config-prettier';

export default [
    {
        ignores: [
            'node_modules/**',
            'out/**',
            'dist/**',
            '.vscode-test/**',
            '.cadcam/**',
        ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        languageOptions: {
            globals: globals.node,
        },
    },
    {
        files: ['**/*.cjs'],
        languageOptions: {
            sourceType: 'commonjs',
        },
        rules: {
            '@typescript-eslint/no-require-imports': 'off',
        },
    },
    {
        files: ['resources/preview/*.js'],
        languageOptions: { globals: { ...globals.browser, acquireVsCodeApi: 'readonly', occtimportjs: 'readonly' } },
    },
    prettier,
];
