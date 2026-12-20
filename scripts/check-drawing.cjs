const ts = require('typescript');
const config = 'tsconfig.recipe-editor-strict.json';
const { config: json, error } = ts.readConfigFile(config, ts.sys.readFile);
const { fileNames, options, errors } = ts.parseJsonConfigFileContent(json ?? {}, ts.sys, process.cwd(), {}, config);
const program = ts.createProgram(fileNames, options);
// Imported JS from the rest of the webview is checked by the main project.
// Limit the additional indexed-access checks to the configured roots.
const diagnostics = [...errors, ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
if (error) diagnostics.push(error);
for (const name of fileNames) {
    const file = program.getSourceFile(name);
    if (!file) throw Error(name);
    diagnostics.push(...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file));
}
if (diagnostics.length) {
    console.error(
        ts.formatDiagnostics(diagnostics, {
            getCanonicalFileName: (name) => name,
            getCurrentDirectory: ts.sys.getCurrentDirectory,
            getNewLine: () => ts.sys.newLine,
        }),
    );
    process.exitCode = 1;
}
