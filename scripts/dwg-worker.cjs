const ts = require('typescript');

// A blob worker cannot resolve a sibling WASM asset relative to import.meta.url.
// Match the URL expression, independent of upstream quoting and whitespace.
function prepareDwgWorker(script) {
    const source = ts.createSourceFile('dwg.js', script, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    const matches = [];
    function visit(node) {
        if (ts.isPropertyAccessExpression(node) && node.name.text === 'href' && ts.isNewExpression(node.expression)) {
            const call = node.expression;
            const [asset, base] = call.arguments ?? [];
            if (
                ts.isIdentifier(call.expression) &&
                call.expression.text === 'URL' &&
                call.arguments?.length === 2 &&
                ts.isStringLiteralLike(asset) &&
                asset.text === 'libredwg-web.wasm' &&
                ts.isPropertyAccessExpression(base) &&
                base.name.text === 'url' &&
                ts.isMetaProperty(base.expression) &&
                base.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
                base.expression.name.text === 'meta'
            )
                matches.push(node);
        }
        ts.forEachChild(node, visit);
    }
    visit(source);
    if (matches.length !== 1) throw Error('Unsupported LibreDWG worker build: expected one WASM URL');
    return script.slice(0, matches[0].getStart(source)) + '"__CADCAM_DWG_WASM_URL__"' + script.slice(matches[0].end);
}
module.exports = { prepareDwgWorker };
