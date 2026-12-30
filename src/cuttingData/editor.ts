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
const { search, searchBox, searchClear } = librarySearch(t('Поиск', 'Search'), t('Очистить поиск', 'Clear search'));
const filterHost = document.querySelector('#filter')!;
filterHost.prepend(searchBox);
const isoControl = document.createElement('div');
isoControl.className = 'iso-filter';
const isoLabel = document.createElement('label');
isoLabel.textContent = 'ISO';
const isoFilter = document.createElement('select');
isoFilter.id = 'iso-filter';
isoLabel.htmlFor = isoFilter.id;
isoControl.append(isoLabel, isoFilter);
isoFilter.add(new Option(t('Все материалы', 'All materials'), ''));
for (const name of ['ISO P', 'ISO M', 'ISO K', 'ISO N', 'ISO S']) isoFilter.add(new Option(name, name));
filterHost.insertBefore(isoControl, filterHost.querySelector('span'));
const list = document.querySelector<HTMLElement>('#list')!;
const tabs = {
    rate: t('Режимы резания', 'Cutting data'),
    work: t('Материалы детали', 'Workpiece materials'),
    cutter: t('Материалы инструмента', 'Cutting materials'),
    route: t('Правила обработки', 'Machining rules'),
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
function el<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = '', cls = '') {
    const e = document.createElement(tag);
    e.className = cls;
    e.textContent = text;
    parent.append(e);
    return e;
}
function button(parent: HTMLElement, label: string, click: () => void, cls = '') {
    const b = el(parent, 'button', label, cls);
    b.type = 'button';
    b.onclick = click;
    return b;
}
function confirmAction(message: string, next: () => void) {
    notice.replaceChildren();
    el(notice, 'span', message);
    button(notice, t('Да', 'Yes'), () => {
        notice.replaceChildren();
        next();
    });
    button(notice, t('Отмена', 'Cancel'), () => notice.replaceChildren());
}
function leave(next: () => void) {
    if (busy) return;
    if (dirty) confirmAction(t('Отменить изменения?', 'Discard changes?'), next);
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
        if (!isoFilter.value) return true;
        if (tab === 'rate') return 'strategy' in r && r.material === isoFilter.value;
        if (tab === 'work') return 'name' in r && r.name === isoFilter.value;
        return true;
    });
const title = (r: Item) => ('strategy' in r ? r.material + ' / ' + r.toolMaterial : 'name' in r ? r.name : r.label);
const mode = (id: string) => state.strategies.find((s) => s.id === id)?.mode;
const feedUnit = (id: string) =>
    mode(id) === 'pitch' ? 'mm' : mode(id) === 'per_tooth' ? t('мм/зуб', 'mm/tooth') : t('мм/об', 'mm/rev');
function table() {
    list.replaceChildren();
    isoControl.hidden = tab !== 'rate' && tab !== 'work';
    const table = el(list, 'table');
    const head = el(el(table, 'thead'), 'tr');
    const columns =
        tab === 'rate'
            ? [
                  t('Деталь', 'Workpiece'),
                  t('Инструмент', 'Tool material'),
                  t('Операция', 'Operation'),
                  t('Vc, м/мин', 'Vc, m/min'),
                  t('Подача', 'Feed'),
              ]
            : tab === 'route'
              ? [t('Элемент', 'Feature'), t('Обработка', 'Process'), t('Основная операция', 'Preferred operation')]
              : [t('Обозначение', 'Designation'), t('Количество режимов', 'Rate count')];
    for (const c of columns) el(head, 'th', c);
    const body = el(table, 'tbody');
    const q = search.value.toLowerCase().trim();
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
                  ? [r.name, String(state.rates.filter((a) => a[r.kind] === r.id).length)]
                  : [r.label, r.machine, operation(r.preferred[0])];
        if (![...cells, String(r.id), 'strategy' in r ? r.strategy : ''].join(' ').toLowerCase().includes(q)) continue;
        const row = el(body, 'tr');
        row.tabIndex = 0;
        row.setAttribute('aria-selected', String(current === r));
        row.onclick = () => leave(() => select(r));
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
        });
    }
    document.querySelector('#filter > span')!.textContent = String(body.rows.length) + ' / ' + pool.length;
    if (!body.rows.length) el(list, 'p', t('Нет записей', 'No records'));
}
function rateEditor(rate?: Rate) {
    const work = t('Материал детали', 'Workpiece material'),
        cutter = t('Материал инструмента', 'Cutting material');
    function choice(label: string, options: [string, string][], value?: string | number) {
        const select = el(el(details, 'label', label), 'select');
        if (value === undefined) select.add(new Option(t('Выберите…', 'Choose…'), ''));
        for (const [id, n] of options) select.add(new Option(n, id));
        select.value = String(value ?? '');
        select.required = true;
        return select;
    }
    const w = materialPicker(details, 'work', work, state.materials, rate?.work);
    const c = materialPicker(details, 'cutter', cutter, state.materials, rate?.cutter);
    const op = choice(
        t('Операция', 'Operation'),
        state.strategies.filter((s) => s.machine !== 'cutting').map((s) => [s.id, operation(s.id)]),
        rate?.strategy,
    );
    const params = el(details, 'div', '', 'parameters');
    const inputs = new Map<NumericField, HTMLInputElement>();
    function draw() {
        params.replaceChildren();
        inputs.clear();
        if (!op.value) return;
        el(params, 'h4', t('Параметры резания', 'Cutting parameters'));
        for (const key of parameters(op.value)) {
            const label = el(
                params,
                'label',
                key === 'feed' && mode(op.value) === 'pitch'
                    ? t('Шаг резьбы', 'Thread pitch')
                    : key === 'maxStepdown' && op.value === 'drilling.G83'
                      ? t('Шаг сверления', 'Peck depth')
                      : fields[key],
            );
            const input = el(label, 'input');
            inputs.set(key, input);
            input.type = 'number';
            input.step = 'any';
            input.min = '0';
            input.required = key === 'vc' || key === 'feed';
            const value = rate?.[key];
            if (rate?.strategy === op.value && value != null) input.value = fmt(value);
            el(
                label,
                'span',
                key === 'vc'
                    ? t('м/мин', 'm/min')
                    : key === 'feed'
                      ? feedUnit(op.value)
                      : key === 'plungePerRev' || key === 'maxHelixStep'
                        ? t('мм/об', 'mm/rev')
                        : t('мм', 'mm'),
            );
        }
    }
    op.onchange = draw;
    draw();
    const original = rate?.source ?? '';
    const url = original.match(/https?:\/\/[^\s]+/)?.[0] ?? '';
    const conditions = original.replace(url, '').replace(/^[\s·•]+|[\s·•]+$/g, '');
    const source = el(el(details, 'label', t('Источник', 'Source'), 'wide'), 'input');
    const notes = el(el(details, 'label', t('Условия обработки', 'Cutting conditions'), 'wide'), 'textarea');
    source.value = url || original;
    notes.value = url ? conditions : '';
    source.placeholder = t('URL или название источника', 'URL or source name');
    notes.placeholder = t('Условия обработки и примечания', 'Cutting conditions and notes');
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
        notes.setCustomValidity(
            provenance().length > 512
                ? t('Максимум 512 символов в двух полях', 'Maximum 512 characters across both fields')
                : '',
        );
    }
    source.oninput = notes.oninput = validateSource;
    return () => {
        const numbers = Object.fromEntries(
            state.fields.map((k) => [k, inputs.get(k)?.value ? Number(inputs.get(k)!.value) : null]),
        ) as Record<NumericField, number | null>;
        send({
            ...numbers,
            action: 'rate',
            id: rate?.id ?? 0,
            work: Number(w.value),
            cutter: Number(c.value),
            source: provenance(),
            strategy: op.value,
            approved: true,
        });
    };
}
function routeEditor(feature?: Feature) {
    const label = el(el(details, 'label', t('Элемент', 'Feature')), 'input');
    label.value = feature?.label ?? '';
    label.required = true;
    label.maxLength = 128;
    label.placeholder = t('Название элемента обработки', 'Feature name');
    const machine = el(el(details, 'label', t('Обработка', 'Process')), 'select');
    for (const value of ['milling', 'turning', 'cutting']) machine.add(new Option(value, value));
    machine.value = feature?.machine ?? 'milling';
    const primary = el(el(details, 'label', t('Основная операция', 'Primary operation')), 'select');
    primary.required = true;
    function fillPrimary(selected?: string) {
        primary.replaceChildren();
        const all = state.strategies.filter((s) => s.machine === machine.value).map((s) => s.id);
        for (const id of all) primary.add(new Option(operation(id), id));
        primary.value = selected && all.includes(selected) ? selected : (all[0] ?? '');
    }
    fillPrimary(feature?.preferred[0]);
    machine.onchange = () => {
        fillPrimary();
        dirty = true;
        syncFooter();
    };
    primary.onchange = () => {
        dirty = true;
        syncFooter();
    };
    return () => {
        const machineValue = machine.value;
        const sameMachine = Boolean(feature && feature.machine === machineValue);
        const existing = feature ? [...feature.preferred, ...feature.alternatives] : [];
        const order = (
            sameMachine ? [primary.value, ...existing.filter((id) => id !== primary.value)] : [primary.value]
        ).filter(Boolean);
        const preferredCount = sameMachine ? Math.min(Math.max(1, feature?.preferred.length ?? 1), order.length) : 1;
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
            label: label.value.trim(),
            order,
            preferredCount,
        });
    };
}
function select(item?: Item, adding = false) {
    current = item;
    const routeTab = tab === 'route';
    removeButton.disabled = !item || (routeTab ? !('preferred' in item) : typeof item.id !== 'number');
    form.onsubmit = (e) => e.preventDefault();
    dirty = false;
    notice.replaceChildren();
    details.replaceChildren();
    footer.replaceChildren();
    footerActions = [];
    details.oninput = null;
    table();
    details.scrollTop = 0;
    if (!item && !adding) {
        el(details, 'p', t('Выберите запись', 'Select a record'));
        return;
    }
    el(
        details,
        'h3',
        item ? title(item) : routeTab && adding ? t('Новое правило', 'New rule') : tabs[tab],
        'detail-title',
    );
    let save: () => void;
    if (tab === 'rate') save = rateEditor(item && 'strategy' in item ? item : undefined);
    else if (tab === 'route') save = routeEditor(item && 'preferred' in item ? item : undefined);
    else {
        const kind = tab === 'work' ? 'work' : 'cutter';
        const input = el(el(details, 'label', t('Обозначение', 'Designation')), 'input');
        input.value = item ? title(item) : '';
        input.required = true;
        input.maxLength = 128;
        save = () => send({ action: 'material', kind, id: Number(item?.id ?? 0), name: input.value });
    }
    form.onsubmit = (e) => {
        e.preventDefault();
        save();
    };
    const saveButton = el(footer, 'button', t('Сохранить', 'Save'), 'primary');
    saveButton.type = 'submit';
    const cancelButton = button(footer, t('Отмена', 'Cancel'), () => select(item ?? items()[0]));
    footerActions = [saveButton, cancelButton];
    syncFooter();
}
const addButton = libraryButton(t('Добавить', 'Add'), () => leave(() => select(undefined, true)), true);
const removeButton = libraryButton(t('Удалить', 'Remove'), () => {
    const item = current;
    if (!item) return;
    confirmAction(t('Удалить', 'Remove') + ' «' + title(item) + '»?', () => {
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
    libraryHeader(
        t('Материалы и режимы резания', 'Materials and cutting data'),
        t('Фрезерование и точение', 'Milling and turning'),
        addButton,
        removeButton,
    ),
);
function render(item?: Item) {
    const nav = document.querySelector('nav')!;
    nav.replaceChildren();
    for (const key of Object.keys(tabs) as Tab[]) {
        button(
            nav,
            tabs[key],
            () =>
                leave(() => {
                    tab = key;
                    search.value = '';
                    searchClear.hidden = true;
                    render();
                }),
            key === tab ? 'detail-tab active' : 'detail-tab',
        );
    }
    select(item ?? visibleItems()[0] ?? items()[0]);
}
search.placeholder = t('Поиск', 'Search');
search.oninput = table;
isoFilter.onchange = table;
form.oninput = () => {
    dirty = true;
    notice.replaceChildren();
    syncFooter();
};
window.addEventListener('message', ({ data }: MessageEvent<Response>) => {
    busy = false;
    document.body.inert = false;
    if ('error' in data) {
        notice.textContent = data.error.includes('UNIQUE')
            ? t('Запись уже существует', 'Duplicate entry')
            : data.error.includes('FOREIGN KEY')
              ? t('Материал используется', 'Material in use')
              : data.error;
        return;
    }
    const change = pending;
    state = data;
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
    if (change) {
        search.value = '';
        searchClear.hidden = true;
        if (
            isoFilter.value &&
            (!selected ||
                (tab === 'rate' && 'strategy' in selected && selected.material !== isoFilter.value) ||
                (tab === 'work' && 'name' in selected && selected.name !== isoFilter.value))
        )
            isoFilter.value = '';
    }
    render(selected);
    if (change)
        notice.textContent =
            change.action === 'removeRate' || change.action === 'removeMaterial' || change.action === 'removeFeature'
                ? t('Удалено', 'Removed')
                : t('Сохранено', 'Saved');
});
if (splitter) {
    const STORAGE_KEY = 'cadcam.cuttingData.detailWidth';
    const MIN_FORM = 300;
    const MIN_LIST = 280;
    let drag: { x: number; width: number } | undefined;
    const readWidth = () => {
        try {
            return Number(localStorage.getItem(STORAGE_KEY));
        } catch {
            return NaN;
        }
    };
    const maxWidth = () => Math.max(MIN_FORM, main.clientWidth - MIN_LIST - splitter.getBoundingClientRect().width);
    function applyWidth(width: number, persist = true) {
        const clamped = Math.round(Math.min(Math.max(width, MIN_FORM), maxWidth()));
        main.style.setProperty('--detail-width', clamped + 'px');
        splitter.setAttribute('aria-valuemin', String(MIN_FORM));
        splitter.setAttribute('aria-valuemax', String(Math.round(maxWidth())));
        splitter.setAttribute('aria-valuenow', String(clamped));
        if (persist)
            try {
                localStorage.setItem(STORAGE_KEY, String(clamped));
            } catch {
                /* Storage can be unavailable in restricted webviews. */
            }
    }
    const saved = readWidth();
    if (Number.isFinite(saved) && saved > 0) applyWidth(saved, false);
    else splitter.setAttribute('aria-valuenow', String(Math.round(form.getBoundingClientRect().width)));
    splitter.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        drag = { x: e.clientX, width: form.getBoundingClientRect().width };
        splitter.setPointerCapture(e.pointerId);
        splitter.classList.add('dragging');
        document.body.classList.add('resizing');
        e.preventDefault();
    });
    splitter.addEventListener('pointermove', (e) => {
        if (drag) applyWidth(drag.width - (e.clientX - drag.x));
    });
    const endDrag = (e: PointerEvent) => {
        if (!drag) return;
        drag = undefined;
        splitter.classList.remove('dragging');
        document.body.classList.remove('resizing');
        if (splitter.hasPointerCapture(e.pointerId)) splitter.releasePointerCapture(e.pointerId);
    };
    splitter.addEventListener('pointerup', endDrag);
    splitter.addEventListener('pointercancel', endDrag);
    splitter.addEventListener('lostpointercapture', () => {
        drag = undefined;
        splitter.classList.remove('dragging');
        document.body.classList.remove('resizing');
    });
    splitter.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        if (e.key === 'Home') applyWidth(MIN_FORM);
        else if (e.key === 'End') applyWidth(maxWidth());
        else applyWidth(form.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 16 : -16));
    });
    splitter.addEventListener('dblclick', () => {
        main.style.removeProperty('--detail-width');
        try {
            localStorage.removeItem(STORAGE_KEY);
        } catch {
            /* Storage can be unavailable in restricted webviews. */
        }
        splitter.setAttribute('aria-valuenow', String(Math.round(form.getBoundingClientRect().width)));
    });
    new ResizeObserver(() => {
        if (main.style.getPropertyValue('--detail-width')) applyWidth(form.getBoundingClientRect().width, false);
    }).observe(main);
}
send();
