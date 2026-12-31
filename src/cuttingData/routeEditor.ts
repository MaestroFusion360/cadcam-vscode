import { featureLabel } from './labels';
import { el, button } from '../libraryUi/elements';
import { operation, t } from './operations';
import type { Change, CuttingState, Feature } from '../../types/protocol/cutting';

export function machineName(machine: string) {
    return machine === 'milling' ? t('Milling') : machine === 'turning' ? t('Turning') : t('Laser cutting');
}

export function routeEditor(
    details: HTMLElement,
    state: CuttingState,
    send: (change: Change) => void,
    feature?: Feature,
) {
    const label = el(el(details, 'label', t('Feature')), 'input');
    const originalLabel = feature ? featureLabel(feature, t) : '';
    label.value = originalLabel;
    label.required = true;
    label.maxLength = 128;
    label.placeholder = t('Feature name');
    const machine = el(el(details, 'label', t('Process')), 'select');
    for (const value of ['milling', 'turning', 'cutting']) machine.add(new Option(machineName(value), value));
    machine.value = feature?.machine ?? 'milling';

    const route = el(details, 'div', '', 'route-editor');
    const notes = el(el(details, 'label', t('Notes'), 'wide'), 'textarea');
    notes.rows = 4;
    notes.value = feature?.notes.join('\n') ?? '';
    // Switching machines and back must not silently discard a custom operation order.
    const drafts = new Map<string, { preferred: string[]; alternatives: string[] }>();
    if (feature)
        drafts.set(feature.machine, { preferred: [...feature.preferred], alternatives: [...feature.alternatives] });
    function draw(focus?: string) {
        const available = state.strategies.filter((s) => s.machine === machine.value).map((s) => s.id);
        const plan = drafts.get(machine.value) ?? { preferred: [], alternatives: [] };
        drafts.set(machine.value, plan);
        route.replaceChildren();
        const assigned = new Set([...plan.preferred, ...plan.alternatives]);
        for (const group of ['preferred', 'alternatives'] as const) {
            const ids = plan[group];
            const heading = group === 'preferred' ? t('Preferred operations') : t('Alternatives');
            el(route, 'h4', heading);
            function changed(focus?: string) {
                draw(focus);
                route.dispatchEvent(new Event('input', { bubbles: true }));
            }
            ids.forEach((id, index) => {
                const row = el(route, 'div', '', 'route');
                const caption = el(row, 'span', String(index + 1) + '. ' + operation(id));
                caption.title = id;
                const action = (icon: string, title: string, run: () => void, disabled = false) => {
                    const b = button(row, icon, run);
                    b.disabled = disabled;
                    b.title = title;
                    b.setAttribute('aria-label', title + ' · ' + operation(id));
                    return b;
                };
                const move = (delta: number) => {
                    ids.splice(index, 1);
                    ids.splice(index + delta, 0, id);
                    changed(id);
                };
                action('↑', t('Move up'), () => move(-1), index === 0);
                action('↓', t('Move down'), () => move(1), index === ids.length - 1);
                action(
                    group === 'preferred' ? '⇣' : '⇡',
                    group === 'preferred' ? t('Move to alternatives') : t('Move to preferred'),
                    () => {
                        ids.splice(index, 1);
                        plan[group === 'preferred' ? 'alternatives' : 'preferred'].push(id);
                        changed(id);
                    },
                );
                action('×', t('Remove'), () => {
                    ids.splice(index, 1);
                    changed();
                });
                if (focus === id) {
                    caption.tabIndex = -1;
                    caption.focus();
                }
            });
            const choose = el(route, 'select');
            choose.setAttribute('aria-label', heading);
            choose.add(new Option(t('Add operation…'), ''));
            for (const id of available) if (!assigned.has(id)) choose.add(new Option(operation(id), id));
            choose.required = group === 'preferred' && !ids.length;
            choose.hidden = choose.options.length === 1 && !choose.required;
            choose.onchange = () => {
                if (choose.value) {
                    ids.push(choose.value);
                    changed(choose.value);
                }
            };
        }
    }
    machine.onchange = () => draw();
    draw();
    return () => {
        const machineValue = machine.value;
        const plan = drafts.get(machineValue)!;
        const order = [...plan.preferred, ...plan.alternatives];
        const preferredCount = plan.preferred.length;
        if (!preferredCount) return;
        const translit: Record<string, string> = {
            а: 'a',
            б: 'b',
            в: 'v',
            г: 'g',
            д: 'd',
            е: 'e',
            ё: 'e',
            ж: 'zh',
            з: 'z',
            и: 'i',
            й: 'y',
            к: 'k',
            л: 'l',
            м: 'm',
            н: 'n',
            о: 'o',
            п: 'p',
            р: 'r',
            с: 's',
            т: 't',
            у: 'u',
            ф: 'f',
            х: 'h',
            ц: 'c',
            ч: 'ch',
            ш: 'sh',
            щ: 'sch',
            ъ: '',
            ы: 'y',
            ь: '',
            э: 'e',
            ю: 'yu',
            я: 'ya',
        };
        const slug = (value: string) =>
            [...value.toLowerCase()]
                .map((char) => translit[char] ?? char)
                .join('')
                .replace(/[^a-z0-9]+/g, '_')
                .replace(/^_+|_+$/g, '')
                .slice(0, 80) || 'rule';
        let featureId = feature?.id ?? slug(label.value);
        if (!feature) {
            const base = featureId;
            let suffix = 2;
            while (state.features.some((item) => item.machine === machineValue && item.id === featureId))
                featureId = `${base}_${suffix++}`;
        }
        send({
            action: 'rule',
            id: 0,
            ...(feature ? { original: { machine: feature.machine, feature: feature.id } } : {}),
            machine: machineValue,
            feature: featureId,
            label: feature && originalLabel === label.value ? feature.label : label.value.trim(),
            order,
            preferredCount,
            notes:
                notes.value === (feature?.notes.join('\n') ?? '')
                    ? (feature?.notes ?? [])
                    : notes.value
                          .split('\n')
                          .map((line) => line.trim())
                          .filter(Boolean),
        });
    };
}
