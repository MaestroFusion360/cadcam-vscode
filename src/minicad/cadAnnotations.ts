import { t } from '../core/localization';
import { record } from '../core/model';
import { CAD_MAP } from '../catalog/opCatalog';

/** Present native annotation settings without adding implicit changes to a recipe. */
export function annotationEditor(report: unknown, handle: string) {
    if (!record(report)) throw new Error(t('MiniCAD did not return drawing annotations.'));
    const matches = (entry: unknown): entry is Record<string, unknown> =>
        record(entry) && typeof entry.handle === 'string' && entry.handle.toUpperCase() === handle;
    const hatch = Array.isArray(report.hatches) ? report.hatches.find(matches) : undefined;
    if (hatch) {
        return {
            op: 'hatch_edit',
            fields: {
                pattern: hatch.pattern,
                scale: hatch.scale ?? undefined,
                angle: hatch.angle_deg ?? undefined,
                solid: hatch.solid,
            },
        };
    }
    const table = Array.isArray(report.tables) ? report.tables.find(matches) : undefined;
    const operation = CAD_MAP.get('table_edit');
    if (table && record(table.parameters) && operation) {
        const parameters = table.parameters;
        const fields = Object.fromEntries(
            operation.fields.flatMap(({ key }) =>
                Object.hasOwn(parameters, key) && key !== 'select' ? [[key, parameters[key]]] : [],
            ),
        );
        return { op: 'table_edit', fields };
    }
    if (matches(report.requirements) && record(report.requirements.template)) {
        return {
            op: 'requirements_edit',
            fields: { items: report.requirements.template.items, width: report.requirements.template.width },
        };
    }
    const text = Array.isArray(report.texts) ? report.texts.find(matches) : undefined;
    if (text && typeof text.text === 'string' && (text.type === 'TEXT' || text.type === 'MTEXT')) {
        return { op: 'text_edit', fields: { text: text.text }, multiline: text.type === 'MTEXT' };
    }
    if (!Array.isArray(report.texts))
        throw new Error(t('Update MiniCAD CLI to edit TEXT and MTEXT in the recipe editor.'));
    throw new Error(t('Select a hatch, editable text, table or technical requirements block.'));
}
