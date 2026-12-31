import { featureLabel } from './labels';
import { el, button } from '../libraryUi/elements';
import { detailSplitter } from '../libraryUi/detailSplitter';
import { routeEditor, machineName } from './routeEditor';
import { navigateRows, libraryShortcuts } from '../libraryUi/navigation';
import { libraryButton, libraryHeader, librarySearch } from '../libraryUi/controls';
import { materialPicker } from './materialPicker';
import type {
    Change,
    CuttingState,
    Feature,
    Material,
    NumericField,
    Rate,
    Request,
    Response,
} from '../../types/protocol/cutting';
import { fields, operation, parameters, t } from './operations';
declare function acquireVsCodeApi(): { postMessage(request: Request): void };
const api = acquireVsCodeApi();
const form = document.querySelector('form')!;
const details = document.querySelector('article')!;
const footer = document.querySelector('footer')!;
const notice = document.querySelector('output')!;
const main = document.querySelector('main')!;
const splitter = document.querySelector<HTMLElement>('#splitter')!;
const { search, searchBox, searchClear } = librarySearch(t('Search'), t('Clear search'));
const filterHost = document.querySelector('#filter')!;
filterHost.prepend(searchBox);
function filterSelect(title: string) {
    const select = document.createElement('select');
    select.setAttribute('aria-label', title);
    select.add(new Option(title, ''));
    filterHost.insertBefore(select, filterHost.querySelector('span'));
    return select;
}
const materialFilter = filterSelect(t('All materials'));
const processFilter = filterSelect(t('All processes'));
const processes = new Map<string, string>();
const list = document.querySelector<HTMLElement>('#list')!;
const syncRows = navigateRows(list, 'tbody tr');
const rowByItem = new Map<Item, HTMLTableRowElement>();
const rateCounts = new Map<number, number>();
const modes = new Map<string, CuttingState['strategies'][number]['mode']>();
const tabs = {
    rate: t('Cutting data'),
    work: t('Workpiece materials'),
    cutter: t('Cutting materials'),
    route: t('Machining rules'),
};
type Tab = keyof typeof tabs;
type Item = Rate | Material | Feature;
let state: CuttingState,
    tab: Tab = 'rate',
    current: Item | undefined,
    dirty = false,
    busy = false;
let pending: Change | undefined;
let footerActions: HTMLButtonElement[] = [];
function syncFooter() {
    for (const action of footerActions) action.hidden = !dirty;
}
const fmt = (n: number) => String(Number(n.toPrecision(14)));
function confirmAction(message: string, next: () => void) {
    notice.replaceChildren();
    el(notice, 'span', message);
    button(notice, t('Yes'), () => {
        notice.replaceChildren();
        next();
    });
    button(notice, t('Cancel'), () => notice.replaceChildren());
}
function leave(next: () => void) {
    if (busy) return;
    if (dirty) confirmAction(t('Discard changes?'), next);
    else next();
}
function send(change?: Change) {
    if (busy) return;
    busy = true;
    pending = change;
    document.body.inert = true;
    api.postMessage(change ? { ...change, revision: state.revision } : 'load');
}
const items = (): Item[] =>
    tab === 'route' ? state.features : tab === 'rate' ? state.rates : state.materials.filter((m) => m.kind === tab);
const visibleItems = (): Item[] =>
    items().filter((r) => {
        if ('strategy' in r)
            return (
                (!materialFilter.value || r.work === Number(materialFilter.value)) &&
                (!processFilter.value || processes.get(r.strategy) === processFilter.value)
            );
        if ('preferred' in r) return !processFilter.value || r.machine === processFilter.value;
        return true;
    });
const title = (r: Item) =>
    'strategy' in r ? r.material + ' / ' + r.toolMaterial : 'name' in r ? r.name : featureLabel(r, t);
const mode = (id: string) => modes.get(id);
const feedUnit = (id: string) =>
    mode(id) === 'pitch' ? t('mm') : mode(id) === 'per_tooth' ? t('mm/tooth') : t('mm/rev');
function syncSelection() {
    for (const [item, row] of rowByItem) row.setAttribute('aria-selected', String(current === item));
    removeButton.disabled = !current || dirty || !rowByItem.has(current);
    syncRows();
}
function table() {
    rowByItem.clear();
    list.replaceChildren();
    materialFilter.hidden = tab !== 'rate';
    processFilter.hidden = tab !== 'rate' && tab !== 'route';
    const table = el(list, 'table');
    const head = el(el(table, 'thead'), 'tr');
    const columns =
        tab === 'rate'
            ? [t('Workpiece'), t('Tool material'), t('Operation'), t('Vc, m/min'), t('Feed')]
            : tab === 'route'
              ? [t('Feature'), t('Process'), t('Preferred operation')]
              : [t('Designation'), t('Rate count')];
    for (const c of columns) el(head, 'th', c);
    const body = document.createElement('tbody');
    const tokens = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const pool = visibleItems();
    for (const r of pool) {
        const cells =
            'strategy' in r
                ? [
                      r.material,
                      r.toolMaterial,
                      operation(r.strategy),
                      fmt(r.vc),
                      fmt(r.feed) + ' ' + feedUnit(r.strategy),
                  ]
                : 'name' in r
                  ? [r.name, String(rateCounts.get(r.id) ?? 0)]
                  : [featureLabel(r, t), machineName(r.machine), operation(r.preferred[0])];
        const text = [
            ...cells,
            String(r.id),
            'strategy' in r
                ? r.strategy + ' ' + (r.approved ? '' : t('Draft'))
                : 'preferred' in r
                  ? [r.label, ...[...r.preferred, ...r.alternatives].map(operation)].join(' ')
                  : '',
        ]
            .join(' ')
            .toLowerCase();
        if (!tokens.every((token) => text.includes(token))) continue;
        const row = el(body, 'tr');
        rowByItem.set(r, row);
        row.onclick = () => {
            if (r !== current)
                leave(() => {
                    select(r);
                    row.focus({ preventScroll: true });
                });
        };
        row.onkeydown = (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                row.click();
            }
        };
        cells.forEach((v, i) => {
            const cell = el(row, 'td', v);
            cell.title = v;
            cell.dataset.label = columns[i];
            if (i === 2 && 'strategy' in r && !r.approved) {
                cell.classList.add('draft-rate');
                cell.textContent = t('Draft') + ' · ' + v;
            }
        });
    }
    table.append(body);
    document.querySelector('#filter > span')!.textContent = String(body.rows.length) + ' / ' + pool.length;
    syncSelection();
    if (!body.rows.length) el(list, 'p', t('No records'));
}
function rateEditor(rate?: Rate) {
    const work = t('Workpiece material'),
        cutter = t('Cutting material');
    const w = materialPicker(details, 'work', work, state.materials, rate?.work);
    const c = materialPicker(details, 'cutter', cutter, state.materials, rate?.cutter);
    const op = el(el(details, 'label', t('Operation'), 'wide'), 'select');
    op.required = true;
    if (!rate) op.add(new Option(t('Choose…'), ''));
    for (const machine of ['milling', 'turning']) {
        const group = el(op, 'optgroup');
        group.label = machineName(machine);
        for (const strategy of state.strategies) {
            if (strategy.machine === machine) group.append(new Option(operation(strategy.id), strategy.id));
        }
    }
    op.value = rate?.strategy ?? '';
    if (!rate && materialFilter.value) w.value = materialFilter.value;
    const enabled = el(details, 'label', '', 'rate-enabled');
    const approved = el(enabled, 'input');
    approved.type = 'checkbox';
    approved.checked = rate?.approved === 1;
    el(enabled, 'span', t('Use for automatic tool selection'));
    const params = el(details, 'div', '', 'parameters');
    const inputs = new Map<NumericField, HTMLInputElement>();
    const drafts = new Map<string, Map<NumericField, string>>();
    let previous = '';
    function draw() {
        if (previous) drafts.set(previous, new Map([...inputs].map(([key, input]) => [key, input.value])));
        previous = op.value;
        params.replaceChildren();
        inputs.clear();
        if (!op.value) return;
        el(params, 'h4', t('Cutting parameters'));
        for (const key of parameters(op.value)) {
            const label = el(
                params,
                'label',
                key === 'feed' && mode(op.value) === 'pitch'
                    ? t('Thread pitch')
                    : key === 'maxStepdown' && op.value === 'drilling.G83'
                      ? t('Peck depth')
                      : fields[key],
            );
            const input = el(label, 'input');
            inputs.set(key, input);
            input.type = 'number';
            input.step = 'any';
            input.min = '0';
            input.required = key === 'vc' || key === 'feed';
            const value = rate?.[key];
            input.value =
                drafts.get(op.value)?.get(key) ?? (rate?.strategy === op.value && value != null ? fmt(value) : '');
            input.oninput = () =>
                input.setCustomValidity(input.value && input.valueAsNumber <= 0 ? t('Enter a positive value.') : '');
            el(
                label,
                'span',
                key === 'vc'
                    ? t('m/min')
                    : key === 'feed'
                      ? feedUnit(op.value)
                      : key === 'plungePerRev' || key === 'maxHelixStep'
                        ? t('mm/rev')
                        : t('mm'),
            );
        }
    }
    op.onchange = () => {
        approved.checked = false;
        draw();
    };
    w.onchange = c.onchange = () => {
        approved.checked = false;
    };
    draw();
    const original = rate?.source ?? '';
    const url = original.match(/https?:\/\/[^\s]+/)?.[0] ?? '';
    const [reference, ...parts] = original.split(' · ');
    const conditions = url ? original.replace(url, '').replace(/^[\s·•]+|[\s·•]+$/g, '') : parts.join(' · ');
    const source = el(el(details, 'label', t('Source'), 'wide'), 'input');
    const notes = el(el(details, 'label', t('Cutting conditions'), 'wide'), 'textarea');
    source.value = url || reference;
    notes.value = conditions;
    source.placeholder = t('URL or source name');
    notes.placeholder = t('Cutting conditions and notes');
    notes.rows = 3;
    notes.wrap = 'soft';
    source.required = true;
    source.maxLength = notes.maxLength = 512;
    source.title = source.value;
    notes.title = notes.value;
    const initial = [source.value, notes.value];
    const provenance = () =>
        source.value === initial[0] && notes.value === initial[1]
            ? original
            : [source.value.trim(), notes.value.trim()].filter(Boolean).join(' · ');
    function validateSource() {
        source.title = source.value;
        notes.title = notes.value;
        notes.setCustomValidity(provenance().length > 512 ? t('Maximum 512 characters across both fields') : '');
    }
    source.oninput = notes.oninput = validateSource;
    return () => {
        const numbers = Object.fromEntries(
            state.fields.map((k) => {
                const input = inputs.get(k);
                // Preserve catalog limits not exposed by this strategy's form.
                return [
                    k,
                    input ? (input.value ? input.valueAsNumber : null) : rate?.strategy === op.value ? rate[k] : null,
                ];
            }),
        ) as Record<NumericField, number | null>;
        send({
            ...numbers,
            action: 'rate',
            id: rate?.id ?? 0,
            work: Number(w.value),
            cutter: Number(c.value),
            source: provenance(),
            strategy: op.value,
            approved: approved.checked,
        });
    };
}
function select(item?: Item, adding = false) {
    current = item;
    const routeTab = tab === 'route';

    form.onsubmit = (e) => e.preventDefault();
    dirty = false;
    notice.replaceChildren();
    details.replaceChildren();
    footer.replaceChildren();
    footerActions = [];
    details.oninput = null;
    syncSelection();
    details.scrollTop = 0;
    if (!item && !adding) {
        el(details, 'p', t('Select a record'));
        return;
    }
    el(details, 'h3', item ? title(item) : routeTab && adding ? t('New rule') : tabs[tab], 'detail-title');
    let save: () => void;
    if (tab === 'rate') save = rateEditor(item && 'strategy' in item ? item : undefined);
    else if (tab === 'route') save = routeEditor(details, state, send, item && 'preferred' in item ? item : undefined);
    else {
        const kind = tab === 'work' ? 'work' : 'cutter';
        const input = el(el(details, 'label', t('Designation')), 'input');
        input.value = item ? title(item) : '';
        input.required = true;
        input.maxLength = 128;
        save = () => send({ action: 'material', kind, id: Number(item?.id ?? 0), name: input.value });
    }
    form.onsubmit = (e) => {
        e.preventDefault();
        if (dirty && !busy) save();
    };
    const saveButton = el(footer, 'button', t('Save'), 'primary');
    saveButton.type = 'submit';
    const cancelButton = button(footer, t('Cancel'), () =>
        select(item && rowByItem.has(item) ? item : rowByItem.keys().next().value),
    );
    footerActions = [saveButton, cancelButton];
    syncFooter();
    if (adding) {
        dirty = true;
        syncFooter();
    }
    if (adding) details.querySelector<HTMLElement>('input, select')?.focus();
}
const addButton = libraryButton(t('Add'), () => leave(() => select(undefined, true)), true);
const removeButton = libraryButton(t('Remove'), () => {
    const item = current;
    if (!item || dirty || !rowByItem.has(item)) return;
    confirmAction(t('Remove') + ' «' + title(item) + '»?', () => {
        if (tab === 'route') {
            if (!('preferred' in item)) return;
            send({ action: 'removeFeature', id: 0, machine: item.machine, feature: item.id });
        } else {
            if (typeof item.id !== 'number') return;
            send({ action: tab === 'rate' ? 'removeRate' : 'removeMaterial', id: item.id });
        }
    });
});
document.body.prepend(
    libraryHeader(t('Materials and cutting data'), t('Milling and turning'), addButton, removeButton),
);
function render(item?: Item) {
    const nav = document.querySelector('nav')!;
    nav.replaceChildren();
    for (const key of Object.keys(tabs) as Tab[]) {
        const tabButton = button(
            nav,
            tabs[key],
            () =>
                leave(() => {
                    if (key === tab) {
                        select(current);
                        return;
                    }
                    tab = key;
                    processFilter.value = materialFilter.value = '';
                    search.value = '';
                    searchClear.hidden = true;
                    render();
                }),
            key === tab ? 'detail-tab active' : 'detail-tab',
        );
        tabButton.setAttribute('aria-pressed', String(key === tab));
    }
    table();
    if (item && !rowByItem.has(item)) {
        search.value = materialFilter.value = processFilter.value = '';
        searchClear.hidden = true;
        table();
    }
    select(item ?? rowByItem.keys().next().value);
    if (current) rowByItem.get(current)?.scrollIntoView({ block: 'nearest' });
}
libraryShortcuts(search, () => {
    if (dirty && !busy) form.requestSubmit();
});
search.placeholder = t('Search');
function filter() {
    if (!state) return;
    table();
    if (!dirty && (!current || !rowByItem.has(current))) select(rowByItem.keys().next().value);
    list.scrollTop = 0;
    if (current) rowByItem.get(current)?.scrollIntoView({ block: 'nearest' });
}
search.oninput = filter;
materialFilter.onchange = processFilter.onchange = filter;
form.oninput = () => {
    dirty = true;
    removeButton.disabled = true;
    notice.replaceChildren();
    syncFooter();
};
window.addEventListener('message', ({ data }: MessageEvent<Response>) => {
    busy = false;
    document.body.inert = false;
    if ('error' in data) {
        notice.textContent = data.error.includes('UNIQUE')
            ? t('Duplicate entry')
            : data.error.includes('FOREIGN KEY')
              ? t('Material in use')
              : data.error;
        return;
    }
    const change = pending;
    pending = undefined;
    state = data;
    const workId = materialFilter.value;
    const machine = processFilter.value;
    materialFilter.replaceChildren(new Option(t('All materials'), ''));
    for (const material of state.materials)
        if (material.kind === 'work') materialFilter.add(new Option(material.name, String(material.id)));
    materialFilter.value = workId;
    if (materialFilter.selectedIndex < 0) materialFilter.selectedIndex = 0;
    processes.clear();
    for (const strategy of state.strategies) processes.set(strategy.id, strategy.machine);
    processFilter.replaceChildren(new Option(t('All processes'), ''));
    for (const id of new Set(processes.values())) processFilter.add(new Option(machineName(id), id));
    processFilter.value = machine;
    modes.clear();
    for (const strategy of state.strategies) modes.set(strategy.id, strategy.mode);
    rateCounts.clear();
    for (const rate of state.rates)
        for (const id of [rate.work, rate.cutter]) rateCounts.set(id, (rateCounts.get(id) ?? 0) + 1);
    const selected = items().find((r) =>
        change?.action === 'rate'
            ? 'strategy' in r && r.work === change.work && r.cutter === change.cutter && r.strategy === change.strategy
            : change?.action === 'material'
              ? 'name' in r && r.name === change.name.trim()
              : change?.action === 'route'
                ? 'preferred' in r && r.machine === change.machine && r.id === change.feature
                : change?.action === 'rule'
                  ? 'preferred' in r && r.machine === change.machine && r.id === change.feature
                  : change?.action === 'removeFeature'
                    ? false
                    : r.id === current?.id,
    );
    render(selected);
    if (change)
        notice.textContent =
            change.action === 'removeRate' || change.action === 'removeMaterial' || change.action === 'removeFeature'
                ? t('Removed')
                : t('Saved');
});
detailSplitter(main, splitter, form);
send();
