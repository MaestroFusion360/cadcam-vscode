import type { Material } from '../../types/protocol/cutting';
import { t } from './operations';

export function materialPicker(
    parent: HTMLElement,
    kind: Material['kind'],
    caption: string,
    materials: Material[],
    value: number | undefined,
) {
    const row = document.createElement('div');
    row.className = 'material-picker';
    const label = document.createElement('label');
    label.textContent = caption;
    const select = document.createElement('select');
    select.required = true;
    select.id = 'material-' + kind;
    label.htmlFor = select.id;
    row.append(label, select);
    parent.append(row);
    select.add(new Option(t('Выберите…', 'Choose…'), ''));
    for (const item of materials) if (item.kind === kind) select.add(new Option(item.name, String(item.id)));
    select.value = String(value ?? '');
    return select;
}
