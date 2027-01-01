import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const webviews = [
    'src/web/client/**/*.ts',
    'src/preview/webview/**/*.ts',
    'src/toolLibrary/**/*.ts',
    'src/recipeEditor/shared/**/*.ts',
    'src/recipeEditor/drawing-editor/**/*.ts',
    'src/recipeEditor/scene-editor/**/*.ts',
    'src/recipeEditor/**/*.mjs',
];
const webviewTypes = 'src/recipeEditor/**/*.d.ts';

export default defineConfig([
    {
        ignores: [
            'node_modules/**',
            'out/**',
            'src/recipeEditor/**/vendor/**',
            'src/recipeEditor/**/*.{min,bundle}.{js,mjs}',
            'dist/**',
            '.vscode-test/**',
            '.cadcam/**',
        ],
    },
    js.configs.recommended,
    {
        name: 'typescript',
        files: ['**/*.{ts,cts,mts}'],
        extends: [tseslint.configs.recommended],
    },
    {
        name: 'node',
        files: ['**/*.{ts,cts,js,cjs}'],
        ignores: [...webviews, webviewTypes],
        languageOptions: { globals: globals.node },
    },
    {
        name: 'node/modules',
        files: ['**/*.{mts,mjs}'],
        ignores: webviews,
        languageOptions: { sourceType: 'module', globals: globals.nodeBuiltin },
    },
    {
        name: 'node/commonjs',
        files: ['**/*.cjs'],
        languageOptions: { sourceType: 'commonjs' },
    },
    {
        name: 'webview',
        files: [...webviews, webviewTypes],
        languageOptions: {
            sourceType: 'module',
            // Three.js is an imported module, not a global injected by VS Code.
            globals: { ...globals.browser, acquireVsCodeApi: 'readonly' },
        },
    },
    {
        name: 'javascript',
        files: ['**/*.{js,mjs,cjs}'],
        plugins: { '@typescript-eslint': tseslint.plugin },
        rules: {
            'no-array-constructor': 'error',
            'no-unused-expressions': 'error',
            '@typescript-eslint/ban-ts-comment': 'error',
        },
    },
    {
        name: 'web/async-handlers',
        files: ['src/web/**/*.ts'],
        ignores: webviews,
        languageOptions: { parserOptions: { project: './tsconfig.json', tsconfigRootDir: import.meta.dirname } },
        rules: { '@typescript-eslint/no-floating-promises': 'error' },
    },
    prettier,
]);
