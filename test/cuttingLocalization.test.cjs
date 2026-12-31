const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const ts = require('typescript');
const bundle = require('../l10n/bundle.l10n.ru.json');
const { cuttingLabelKeys, featureLabel } = require('../out/cuttingData/labels');
const { bundledCatalog } = require('../out/technology/catalogFile');

test('only original catalog feature names are localized', () => {
    const db = new DatabaseSync(bundledCatalog, { readOnly: true });
    try {
        const features = db.prepare('SELECT machine, id, label FROM tech_feature').all();
        assert.ok(features.length > 0);
        for (const feature of features) {
            assert.ok(cuttingLabelKeys.includes(feature.label), feature.label);
            assert.equal(
                featureLabel(feature, (key) => bundle[key]),
                bundle[feature.label],
                feature.id,
            );
            assert.equal(
                featureLabel(feature, (key) => key),
                feature.label,
            );
        }
    } finally {
        db.close();
    }
    for (const [id, label] of [
        ['custom', 'Planar face'],
        ['planar_face', 'Save'],
        ['planar_face', 'Chamfer'],
    ]) {
        assert.equal(featureLabel({ machine: 'milling', id, label }, assert.fail), label);
    }
});

test('cutting-data webview strings come from the Russian localization bundle', () => {
    const keys = new Set(cuttingLabelKeys);
    assert.equal(keys.size, cuttingLabelKeys.length);
    for (const file of ['editor.ts', 'routeEditor.ts', 'materialPicker.ts', 'operations.ts']) {
        const source = ts.createSourceFile(
            file,
            readFileSync(path.join(__dirname, '../src/cuttingData', file), 'utf8'),
            ts.ScriptTarget.Latest,
            true,
        );
        function visit(node) {
            if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') {
                assert.equal(node.arguments.length, 1);
                assert.ok(ts.isStringLiteral(node.arguments[0]));
                assert.ok(keys.has(node.arguments[0].text), node.arguments[0].text);
            }
            ts.forEachChild(node, visit);
        }
        visit(source);
    }
    for (const key of cuttingLabelKeys) assert.ok(Object.hasOwn(bundle, key), key);
    for (const key of [
        'Resize detail pane',
        'Open SQLite catalog',
        'Save a copy of the catalog',
        'Use VS Code profile catalog',
        'Number of teeth',
        'Maximum feed per tooth (mm/tooth)',
    ])
        assert.ok(Object.hasOwn(bundle, key), key);
});
