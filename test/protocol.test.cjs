const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

function parse(path, source = fs.readFileSync(path, 'utf8')) {
    return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
}
function visit(root, callback) {
    callback(root);
    ts.forEachChild(root, (child) => {
        visit(child, callback);
    });
}
function declared(file, names) {
    const result = new Set();
    const source = parse('types/protocol/' + file + '.d.ts');
    for (const name of names) {
        const alias = source.statements.find((n) => ts.isTypeAliasDeclaration(n) && n.name.text === name);
        assert.ok(alias, name);
        visit(alias, (n) => {
            if (ts.isPropertySignature(n) && n.name.getText() === 'type') {
                visit(n.type, (t) => {
                    if (ts.isStringLiteral(t)) result.add(t.text);
                });
            }
        });
    }
    return result;
}
function cases(path, functions) {
    const types = new Set();
    for (const node of parse(path).statements) {
        if (ts.isFunctionDeclaration(node) && functions.includes(node.name.text)) {
            visit(node, (n) => {
                if (ts.isCaseClause(n) && ts.isStringLiteral(n.expression)) types.add(n.expression.text);
            });
        }
    }
    return types;
}
function posts(files) {
    const result = new Set();
    for (const source of files) {
        const forwarded = new Set();
        visit(source, (n) => {
            if (
                !ts.isCallExpression(n) ||
                !['send', 'post', 'bridge.post', 'api.postMessage', 'vscode.postMessage'].includes(
                    n.expression.getText(),
                )
            )
                return;
            const [arg] = n.arguments;
            if (!arg || !ts.isObjectLiteralExpression(arg)) return;
            const type = arg.properties.find((p) => p.name?.getText() === 'type');
            if (ts.isShorthandPropertyAssignment(type)) {
                // requestDocument and requestFile forward their first argument.
                let fn = n.parent;
                while (fn && !ts.isFunctionDeclaration(fn)) fn = fn.parent;
                assert.equal(fn.parameters[0].name.getText(), 'type');
                forwarded.add(fn.name.text);
            } else {
                assert.ok(ts.isStringLiteral(type.initializer), n.getText());
                result.add(type.initializer.text);
            }
        });
        visit(source, (n) => {
            if (ts.isCallExpression(n) && forwarded.has(n.expression.getText())) {
                assert.ok(ts.isStringLiteral(n.arguments[0]));
                result.add(n.arguments[0].text);
            }
        });
    }
    return result;
}
function scripts(root, extension = '.js') {
    return fs
        .readdirSync(root, { recursive: true })
        .filter((p) => p.endsWith(extension) && !p.includes('vendor'))
        .map((p) => parse(root + '/' + p));
}
const base = 'resources/recipe-editor/';
for (const editor of ['drawing', 'scene']) {
    test(editor + ' request types match host cases and webview posts', () => {
        const expected = declared('requests', [
            'RecipeLifecycleRequest',
            editor === 'drawing' ? 'DrawingRequest' : 'SceneRequest',
        ]);
        assert.deepEqual(
            cases('src/recipeEditor/requests.ts', ['recipeLifecycleRequest', editor + 'Request']),
            expected,
        );
        const sent = posts([parse(base + 'js/app/bootstrap.js'), ...scripts(base + editor + '-editor')]);
        // Debug responses go only to the extension-host test client.
        const debug = declared('recipe', ['DebugWebviewMessage']);
        const handled = new Set();
        visit(parse('test/vscode.cjs'), (n) => {
            if (ts.isBinaryExpression(n) && n.left.getText() === 'message.type' && ts.isStringLiteral(n.right))
                handled.add(n.right.text);
        });
        assert.deepEqual(handled, debug);
        assert.deepEqual(sent, new Set([...expected, ...debug]));
    });
}
test('preview request types match host cases and webview posts', () => {
    const expected = declared('preview', ['PreviewWebviewRequest']);
    assert.deepEqual(cases('src/preview/editor/previewMessages.ts', ['previewWebviewRequest']), expected);
    assert.deepEqual(posts(scripts('src/preview/webview', '.ts')), expected);
});
test('point picker request types match host cases and inline posts', () => {
    const expected = declared('webview', ['PointPickerRequest']);
    assert.deepEqual(cases('src/ui/webviewMessages.ts', ['pointPickerRequest']), expected);
    const [, script] = fs.readFileSync('src/ui/pointPicker.ts', 'utf8').match(/<script [^>]+>([\s\S]*?)<\/script>/);
    assert.deepEqual(posts([parse('picker.js', script.replace(/\$\{[^}]+\}/g, '0'))]), expected);
});
