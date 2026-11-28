import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { t } from './localization';

const manifestText: Record<string, string> = JSON.parse(
    readFileSync(path.join(__dirname, '../package.nls.json'), 'utf8'),
);

export function commandText(id: string) {
    return {
        title: t(manifestText[`command.${id}.title`] ?? id),
        description: t(manifestText[`command.${id}.description`] ?? ''),
    };
}
