import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import prettier from 'eslint-config-prettier';

const webviewSources = ['src/preview/webview/*.{js,mjs}', 'resources/recipe-editor/**/*.{js,mjs}'];

export default [
    {
        ignores: [
            'node_modules/**',
            'out/**',
            'resources/recipe-editor/**/vendor/**',
            'resources/recipe-editor/**/*.{min,bundle}.{js,mjs}',
            'dist/**',
            '.vscode-test/**',
            '.cadcam/**',
        ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        ignores: webviewSources,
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
        files: webviewSources,
        languageOptions: { globals: { ...globals.browser, acquireVsCodeApi: 'readonly' } },
    },
    prettier,
];
