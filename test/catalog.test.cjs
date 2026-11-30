const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const { operations } = require('../out/adapters');
const { nativeCommand } = require('../out/nativeCommands');
const { presets } = require('../presets/builtin.json');
const russianManifest = require('../package.nls.ru.json');
const bundle = require('../l10n/bundle.l10n.ru.json');

test('every adapter and built-in preset uses catalogued native commands and flags', () => {
    const errors = [];
    for (const preset of [...operations, ...presets]) {
        for (const step of preset.steps) {
            const id = `${step.app}.${step.command.join('.')}`;
            const command = nativeCommand(id);
            if (!command) {
                errors.push(`${preset.id}: missing native command ${id}`);
                continue;
            }
            const flags = new Set(command.arguments.flatMap((argument) => argument.flags ?? []));
            for (const token of (step.args ?? []).flatMap((arg) => (typeof arg === 'string' ? [arg] : arg.values))) {
                const flag = token.split('=', 1)[0];
                if ((flag === '-o' || /^--[\w-]+$/.test(flag)) && !flags.has(flag)) {
                    errors.push(`${preset.id}: ${id} has no ${flag}`);
                }
            }
        }
    }
    assert.deepEqual(errors, []);
});

test('Russian localization covers command and preset labels and preserves translated characters', () => {
    assert.equal(russianManifest['extension.displayName'], 'Инструменты CAD/CAM');
    assert.equal(bundle['Saved {0}.'], 'Сохранён результат {0}.');
    for (const [key, value] of Object.entries({ ...russianManifest, ...bundle })) {
        assert.doesNotMatch(value, /\?{2,}|\uFFFD/, key);
    }

    const missing = new Set();
    const check = (label) => {
        if (label && !Object.hasOwn(bundle, label)) {
            missing.add(label);
        }
    };
    const sourceDirectory = path.join(__dirname, '../src');
    for (const filename of readdirSync(sourceDirectory).filter((file) => file.endsWith('.ts'))) {
        const source = ts.createSourceFile(
            filename,
            readFileSync(path.join(sourceDirectory, filename), 'utf8'),
            ts.ScriptTarget.Latest,
            true,
        );
        function visit(node) {
            if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') {
                const [argument] = node.arguments;
                if (argument && (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))) {
                    check(argument.text);
                }
            }
            ts.forEachChild(node, visit);
        }
        visit(source);
    }
    for (const preset of [...operations, ...presets]) {
        for (const fields of [preset.inputs, preset.outputs, preset.parameters]) {
            for (const field of Object.values(fields ?? {})) {
                check(field.label);
            }
        }
    }
    for (const preset of presets) {
        check(preset.name);
        check(preset.description);
    }
    assert.deepEqual([...missing], []);
});
