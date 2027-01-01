const { readdirSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
if (process.argv.includes('--native')) {
    const path = require('node:path');
    const { accessSync } = require('node:fs');
    const [mini, egp] = process.argv.slice(3);
    if (!mini || !egp) throw Error('Provide paths to the MiniCAD and EGP checkouts with installed .venv environments.');
    function launcher(root, entry) {
        const python = path.resolve(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
        const script = path.resolve(root, entry);
        accessSync(python);
        accessSync(script);
        return { path: python, args: [script] };
    }
    const cad = launcher(mini, 'cad_cli.py');
    const plot = launcher(egp, 'cli_main.py');
    Object.assign(process.env, {
        CADCAM_MINICAD_SOURCE: path.resolve(mini),
        CADCAM_TECHNOLOGY_MINICAD: cad.args[0],
        MINICAD_PYTHON: cad.path,
        CADCAM_MINICAD_PYTHON: cad.path,
        CADCAM_EGP_PYTHON: plot.path,
        CADCAM_EGP_ENTRY: plot.args[0],
        CADCAM_MINICAD_LAUNCHER: JSON.stringify(cad),
        CADCAM_EGP_LAUNCHER: JSON.stringify(plot),
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONIOENCODING: 'utf-8',
    });
}
const files = readdirSync('test')
    .filter((file) => file.endsWith('.test.cjs'))
    .sort()
    .map((file) => 'test/' + file);
if (!files.length) throw Error('No test files found');
const register = path.resolve(__dirname, 'register-ts-source-loader.cjs');
const setup = path.resolve(__dirname, 'test-setup.cjs');
const nodeOptions = [process.env.NODE_OPTIONS, `--require=${register}`, `--require=${setup}`].filter(Boolean).join(' ');
const result = spawnSync(process.execPath, ['--test', ...files], {
    stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS: nodeOptions },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
