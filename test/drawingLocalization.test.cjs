const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const { drawingLabelKeys } = require('../out/recipeEditor/drawingLabels');

const bundleSource = readFileSync(path.join(__dirname, '../l10n/bundle.l10n.ru.json'), 'utf8');
const bundle = JSON.parse(bundleSource);

test('the Russian localization bundle has no duplicate keys', () => {
    const keys = [...bundleSource.matchAll(/^ {2}"([^"]+)"\s*:/gm)].map((match) => match[1]);
    const seen = new Set();
    const duplicate = keys.find((key) => {
        if (seen.has(key)) return true;
        seen.add(key);
        return false;
    });
    assert.equal(duplicate, undefined);
});

test('the drawing label catalog is unique and has a Russian translation', () => {
    assert.equal(new Set(drawingLabelKeys).size, drawingLabelKeys.length);
    const missing = drawingLabelKeys.filter((key) => !Object.hasOwn(bundle, key));
    assert.deepEqual(missing, []);
});

test('Russian drawing labels preserve the interpolation arguments', () => {
    const placeholders = (text) => [...new Set(text.match(/\{\d+\}/g))].sort();
    for (const key of drawingLabelKeys) {
        assert.deepEqual(placeholders(bundle[key]), placeholders(key), key);
    }
});

test('all literal drawing labels used by the webview are in the catalog', () => {
    const editorRoot = path.join(__dirname, '../resources/recipe-editor/drawing-editor');
    const keys = new Set();
    const collectStrings = (node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) keys.add(node.text);
        ts.forEachChild(node, collectStrings);
    };
    const walk = (directory) => {
        for (const entry of require('node:fs').readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) walk(file);
            else if (file.endsWith('.js') && !file.endsWith('i18n.js')) {
                const source = ts.createSourceFile(
                    file,
                    readFileSync(file, 'utf8'),
                    ts.ScriptTarget.Latest,
                    true,
                    ts.ScriptKind.JS,
                );
                const visit = (node) => {
                    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
                        if (['L', 'template'].includes(node.expression.text)) {
                            for (const argument of node.arguments) collectStrings(argument);
                        }
                        if (
                            node.expression.text === 'fail' &&
                            node.arguments[0] &&
                            ts.isStringLiteral(node.arguments[0])
                        )
                            keys.add(node.arguments[0].text);
                    }
                    if (
                        ts.isNewExpression(node) &&
                        ts.isIdentifier(node.expression) &&
                        node.expression.text === 'ContourError' &&
                        node.arguments?.[0] &&
                        ts.isStringLiteral(node.arguments[0])
                    )
                        keys.add(node.arguments[0].text);
                    ts.forEachChild(node, visit);
                };
                visit(source);
            }
        }
    };
    walk(editorRoot);
    const partial = readFileSync(path.join(__dirname, '../resources/recipe-editor/partials/drawing.html'), 'utf8');
    for (const match of partial.matchAll(/data-i18n(?:-title|-aria|-placeholder)?="([^"]+)"/g)) keys.add(match[1]);
    for (const match of partial.matchAll(/data-length-label="([^"]+)"/g)) keys.add(match[1]);
    const header = readFileSync(path.join(__dirname, '../resources/recipe-editor/js/ui/header-toolbar.js'), 'utf8');
    const drawingTools = header.match(/const DRAWING_TOOLS = \[([\s\S]*?)\];/)?.[1] ?? '';
    for (const match of drawingTools.matchAll(/title: '([^']+)'/g)) keys.add(match[1]);
    const catalog = new Set(drawingLabelKeys);
    assert.deepEqual([...keys].filter((key) => !catalog.has(key)).sort(), []);
});

test('localizeElements applies text, title, aria and placeholder translations', async () => {
    const textNode = { dataset: { i18n: 'Snap' }, textContent: 'Snap' };
    const titleNode = { dataset: { i18nTitle: 'Undo' }, title: 'Undo' };
    const ariaNode = {
        dataset: { i18nAria: 'Close' },
        attributes: {},
        setAttribute(name, value) {
            this.attributes[name] = value;
        },
    };
    const placeholderNode = { dataset: { i18nPlaceholder: 'Search' }, placeholder: 'Search' };
    globalThis.document = {
        querySelectorAll(selector) {
            if (selector === '[data-i18n]') return [textNode];
            if (selector === '[data-i18n-title]') return [titleNode];
            if (selector === '[data-i18n-aria]') return [ariaNode];
            if (selector === '[data-i18n-placeholder]') return [placeholderNode];
            return [];
        },
    };
    const { localizeElements } = await import('../resources/recipe-editor/js/core/dom.js');
    localizeElements((key) => `RU:${key}`);
    assert.equal(textNode.textContent, 'RU:Snap');
    assert.equal(titleNode.title, 'RU:Undo');
    assert.equal(ariaNode.attributes['aria-label'], 'RU:Close');
    assert.equal(placeholderNode.placeholder, 'RU:Search');
});
