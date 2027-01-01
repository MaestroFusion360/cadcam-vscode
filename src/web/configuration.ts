import { realpathSync, readFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
const root = path.resolve(__dirname, '../..');
const realRoot = realpathSync(root);
const out = path.join(root, 'out');
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version as string;
const args = process.argv.slice(2);
const managed = args.includes('--managed') && !!process.send;
if (managed) process.once('disconnect', () => process.exit(0));
const option = <T extends string | number>(name: string, fallback: T): string | T => {
    const value = args.find((arg) => arg.startsWith(`--${name}=`));
    return value ? value.slice(name.length + 3) : fallback;
};
function detectLanguage(): string {
    const explicit = option('lang', process.env.CADCAM_DEV_LANG || '');
    if (explicit) return explicit;
    try {
        const nls = process.env.VSCODE_NLS_CONFIG && JSON.parse(process.env.VSCODE_NLS_CONFIG);
        if (nls?.locale) return String(nls.locale).split(/[-_]/)[0].toLowerCase();
    } catch {
        /* ignore malformed environment */
    }
    for (const file of [
        path.join(homedir(), '.vscode', 'argv.json'),
        path.join(homedir(), '.vscode-insiders', 'argv.json'),
    ]) {
        try {
            const match = /"locale"\s*:\s*"([^"]+)"/.exec(readFileSync(file, 'utf8'));
            if (match) return match[1].split(/[-_]/)[0].toLowerCase();
        } catch {
            /* file may not exist */
        }
    }
    return 'en';
}
const language = detectLanguage();
const preferPort = Number(option('port', process.env.PORT || 4173));
const initialView = option('view', '');
const open = !args.includes('--no-open');
const translations: Record<string, string> = (() => {
    if (!language.startsWith('ru')) return {};
    try {
        return JSON.parse(readFileSync(path.join(root, 'l10n', 'bundle.l10n.ru.json'), 'utf8'));
    } catch {
        return {};
    }
})();
function translate(message: string, ...values: unknown[]) {
    const text = Object.hasOwn(translations, message) ? translations[message] : message;
    return text.replace(/\{(\d+)\}/g, (original, index) => String(values[Number(index)] ?? original));
}

const devDir = path.join(out, 'dev-web');
mkdirSync(devDir, { recursive: true });
const catalogFile = path.join(devDir, 'catalog.sqlite3');
export const runtime: { base: string; server?: import('node:http').Server } = { base: '' };
export {
    root,
    realRoot,
    out,
    version,
    managed,
    option,
    language,
    preferPort,
    initialView,
    open,
    translate,
    devDir,
    catalogFile,
};
