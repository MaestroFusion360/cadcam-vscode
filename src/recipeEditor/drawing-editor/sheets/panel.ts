import type { SheetAction, PageFormat, TitleTag, TitleValues } from './types.js';
import type { DocumentIo, DrawingStore } from '../types.js';
import { originalDxfText } from '../document/dxf-document.js';
import { download } from '../../shared/ui/download.js';
import { element } from '../../shared/core/dom.js';
import { errorMessage } from '../../shared/core/errors.js';
import { L } from '../i18n.js';
import { sheetDocument, formats, following, roles, mainTags } from './sheets.js';
import materials from './materials.json' with { type: 'json' };

const storageKey = 'cadcam.drawing.decoration.v1';
const sizes = Object.keys(formats) as PageFormat[];
/** @param {PageFormat} key */
function formatLabel(key: PageFormat) {
    const [width, height] = formats[key];
    const orientation = width > height ? L('Landscape') : L('Portrait');
    return key.slice(0, 2).toUpperCase() + ' ' + orientation + ' (' + width + ' \u00d7 ' + height + ' mm)';
}
function preferences() {
    try {
        const data = JSON.parse(globalThis.localStorage?.getItem(storageKey) ?? 'null');
        if (data && sizes.includes(data.format))
            return {
                enabled: data.enabled === true,
                opened: data.opened === true,
                form: data.form === 'next' ? 'next' : 'first',
                format: data.format as PageFormat,
            };
    } catch {
        /* Storage is optional in standalone previews. */
    }
    return { enabled: false, opened: false, form: 'first', format: sizes[0] };
}
/** @param {string} text @param {()=>void} click */
function button(text: string, click: () => void) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.onclick = click;
    return b;
}
/** @param {string[]} values @param {string} current @param {string[]} names */
function choices(values: string[], current: string, names: string[]) {
    const control = document.createElement('select');
    values.forEach((v, i) => control.append(new Option(names[i], v)));
    control.value = current;
    return control;
}
/** @param {string} name @param {HTMLElement} control */
function label(name: string, control: HTMLElement) {
    const row = document.createElement('label');
    row.append(name, control);
    return row;
}

/** Editable, theme-aware suggestions. Keep the input as the only source of the saved value.
 * @param {string} name @param {HTMLInputElement|HTMLTextAreaElement} input @param {readonly string[]} choices
 */
export function editableChoice(
    name: string,
    input: HTMLInputElement | HTMLTextAreaElement,
    choices: readonly string[],
) {
    const row = document.createElement('div'),
        caption = document.createElement('label'),
        box = document.createElement('div'),
        list = document.createElement('div');
    row.className = 'sheet-choice-row';
    box.className = 'sheet-choice';
    list.className = 'sheet-suggestions';
    input.id = 'sheet-input-' + input.name;
    caption.htmlFor = input.id;
    caption.textContent = name;
    list.id = input.id + '-options';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', name);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('autocomplete', 'off');
    let index = -1;
    function close() {
        list.hidden = true;
        index = -1;
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
    }
    /** @param {number} next */
    function highlight(next: number) {
        const count = list.children.length;
        if (!count) return;
        list.children[index]?.setAttribute('aria-selected', 'false');
        index = (next + count) % count;
        const item = list.children[index];
        item.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', item.id);
        item.scrollIntoView({ block: 'nearest' });
    }
    /** @param {string} value */
    function choose(value: string) {
        input.value = value;
        close();
        input.focus();
    }
    function open(filter = '') {
        const query = filter.trim().toLowerCase();
        close();
        list.replaceChildren();
        for (const text of choices) {
            if (!text.toLowerCase().includes(query)) continue;
            const item = document.createElement('div');
            item.textContent = text;
            item.id = list.id + '-' + list.children.length;
            item.setAttribute('role', 'option');
            item.onmousedown = (event) => event.preventDefault();
            item.onclick = () => choose(text);
            list.append(item);
        }
        if (!list.children.length) return;
        list.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        const rect = input.getBoundingClientRect();
        list.classList.toggle('above', innerHeight - rect.bottom < 160 && rect.top > innerHeight - rect.bottom);
        const selected = Array.from(list.children).findIndex((item) => item.textContent === input.value);
        if (selected >= 0) highlight(selected);
    }
    const toggle = button('\u25be', () => {
        input.focus();
        if (list.hidden) open();
        else close();
    });
    toggle.tabIndex = -1;
    toggle.setAttribute('aria-label', name);
    toggle.onmousedown = (event) => event.preventDefault();
    input.onclick = () => {
        if (list.hidden) open();
    };
    input.oninput = () => open(input.value);
    input.onblur = close;
    input.addEventListener('keydown', (event) => {
        if (!(event instanceof KeyboardEvent)) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (list.hidden) open();
            highlight(event.key === 'ArrowDown' ? index + 1 : index < 0 ? -1 : index - 1);
        } else if (!list.hidden && (event.key === 'Escape' || event.key === 'Enter')) {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Enter' && index >= 0) choose(list.children[index].textContent ?? '');
            else close();
        }
    });
    close();
    box.append(input, toggle, list);
    row.append(caption, box);
    return row;
}

/** @param {string} title @param {()=>void} submit */
function dialog(title: string, submit: () => void) {
    const modal = element('sheet-dialog');
    const heading = document.createElement('h2');
    heading.id = 'sheet-heading';
    heading.textContent = title;
    const body = document.createElement('div');
    body.className = 'sheet-body';
    const error = document.createElement('div');
    error.setAttribute('role', 'alert');
    const actions = document.createElement('footer');
    /** @param {()=>void} fn */
    function safe(fn: () => void) {
        try {
            error.textContent = '';
            fn();
        } catch (e) {
            error.textContent = errorMessage(e);
        }
    }
    const ok = button(L('Apply'), () =>
        safe(() => {
            submit();
            modal.close();
        }),
    );
    ok.className = 'primary';
    actions.append(
        ok,
        button(L('Cancel'), () => modal.close()),
    );
    modal.replaceChildren(heading, body, error, actions);
    modal.showModal();
    return { body, safe };
}
/** @param {{io:DocumentIo,store:DrawingStore,onChange:()=>void,inspecting:boolean,tell:(message:string,error?:boolean)=>void}} deps */
export function createSheetPanel({
    io,
    store,
    onChange,
    inspecting,
    tell,
}: {
    io: DocumentIo;
    store: DrawingStore;
    onChange: () => void;
    inspecting: boolean;
    tell: (message: string, error?: boolean) => void;
}) {
    const inspect = () => sheetDocument(io.exportDxf()).inspect();
    /** @param {string} text */
    function commit(text: string) {
        if (inspecting) throw Error(L('Read only'));
        io.openDxf(text);
        store.markUnsaved();
        onChange();
    }
    /** @param {SheetAction} action */
    function apply(action: SheetAction) {
        if (action.type === 'title' && store.imported && !inspecting) {
            const source = sheetDocument(originalDxfText(store.imported.source));
            const state = source.inspect();
            if (state.sheets.some((entry) => entry.id === state.active && entry.enabled)) {
                if (store.document.layers.FRAME?.locked) throw Error(L('Read only'));
                io.replaceFrame(source.apply(action));
                return;
            }
        }
        commit(sheetDocument(io.exportDxf()).apply(action));
    }
    /** @param {string} text */
    function decorate(text: string, newDocument = false) {
        const prefs = preferences();
        if (
            inspecting ||
            !(newDocument ? prefs.enabled : prefs.opened) ||
            text.includes('MINICAD_SHEETS') ||
            text.includes('MINICAD_FRAME') ||
            text.includes('OSN_NADPIS')
        )
            return text;
        return sheetDocument(text).apply({
            type: 'change',
            id: 'legacy',
            format: prefs.format,
            form: prefs.form === 'next' ? 'next' : 'first',
            enabled: true,
        });
    }
    function defaults() {
        const prefs = preferences();
        const enabled = document.createElement('input');
        enabled.type = 'checkbox';
        enabled.checked = prefs.enabled;
        const opened = document.createElement('input');
        opened.type = 'checkbox';
        opened.checked = prefs.opened;
        const format = choices(sizes, prefs.format, sizes.map(formatLabel));
        const form = choices(['first', 'next'], prefs.form, [L('First sheet'), L('Following sheet')]);
        function syncForm() {
            form.disabled = !following(format.value);
            if (form.disabled) form.value = 'first';
        }
        format.onchange = syncForm;
        syncForm();
        const { body } = dialog(L('Decoration'), () => {
            globalThis.localStorage.setItem(
                storageKey,
                JSON.stringify({
                    enabled: enabled.checked,
                    opened: opened.checked,
                    form: form.value,
                    format: format.value,
                }),
            );
        });
        body.append(
            label(L('Add a frame to new drawings'), enabled),
            label(L('Add a frame when opening DXF'), opened),
            label(L('Page layout'), format),
            label(L('Frame and title block'), form),
            button(L('Defaults'), () => {
                format.value = sizes[0];
                enabled.checked = false;
                opened.checked = false;
                form.value = 'first';
                syncForm();
            }),
        );
    }
    function manager() {
        const source = io.exportDxf();
        let pending = source;
        const { body, safe } = dialog(L('Document manager'), () => {
            if (pending !== source) commit(pending);
        });
        /** @param {SheetAction} action */
        function edit(action: SheetAction) {
            safe(() => {
                pending = sheetDocument(pending).apply(action);
                render();
            });
        }
        function render() {
            const state = sheetDocument(pending).inspect();
            const grid = document.createElement('div');
            grid.className = 'sheet-grid';
            for (const name of [L('Sheet'), L('Format'), L('Form'), L('Frame'), '']) {
                const cell = document.createElement('strong');
                cell.textContent = name;
                grid.append(cell);
            }
            state.sheets.forEach((entry, i) => {
                const select = button(String(i + 1), () => edit({ type: 'activate', id: entry.id }));
                select.setAttribute('aria-pressed', String(entry.id === state.active));
                select.title = L('Activate sheet');
                const format = choices(sizes, entry.format, sizes.map(formatLabel));
                const form = choices(['first', 'next'], entry.form, [L('First sheet'), L('Following sheet')]);
                form.disabled = !following(entry.format);
                const enabled = document.createElement('input');
                enabled.type = 'checkbox';
                enabled.checked = entry.enabled || entry.custom;
                enabled.disabled = format.disabled = entry.custom;
                if (entry.custom) form.disabled = true;
                const update = () =>
                    edit({
                        type: 'change',
                        id: entry.id,
                        format: format.value as PageFormat,
                        form: form.value === 'next' ? 'next' : 'first',
                        enabled: enabled.checked,
                    });
                format.onchange = form.onchange = enabled.onchange = update;
                const remove = button('\u2212', () => {
                    if (entry.hasContent) {
                        remove.textContent = L('Delete sheet with contents?');
                        remove.onclick = () => edit({ type: 'remove', id: entry.id });
                    } else edit({ type: 'remove', id: entry.id });
                });
                remove.disabled = state.sheets.length === 1;
                remove.title = L('Remove sheet');
                grid.append(select, format, form, enabled, remove);
            });
            body.replaceChildren(
                grid,
                button('+ ' + L('Add sheet'), () => edit({ type: 'add' })),
                button(L('Export active geometry for CAM'), () =>
                    safe(() => download('geometry.dxf', sheetDocument(pending).geometry())),
                ),
            );
        }
        render();
    }
    function title() {
        const state = inspect();
        const entry = state.sheets.find((e) => e.id === state.active);
        if (!entry || (!entry.enabled && !entry.custom)) {
            manager();
            return;
        }
        /** @type {Map<TitleTag,HTMLInputElement|HTMLTextAreaElement>} */
        const inputs: Map<TitleTag, HTMLInputElement | HTMLTextAreaElement> = new Map();
        const { body } = dialog(L('Title block'), () => {
            /** @type {TitleValues} */
            const values: TitleValues = {};
            for (const [tag, input] of inputs) {
                if (input.disabled) continue;
                const value = input.value.trim();
                values[tag] = input.type === 'date' ? value.split('-').reverse().join('.') : value;
            }
            values.SCALE ||= '1:1';
            apply({ type: 'title', values });
        });
        /** @param {TitleTag} tag */
        function field(tag: TitleTag) {
            const input = tag === 'DRAWING_NAME' ? document.createElement('textarea') : document.createElement('input');
            input.value = entry?.title[tag] ?? '';
            input.maxLength = 255;
            input.name = tag;
            if (tag.endsWith('_DATE') && input instanceof HTMLInputElement) {
                const now = new Date();
                const previous = input.value;
                const parts = previous.split('.');
                const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
                    .map((n) => String(n).padStart(2, '0'))
                    .join('-');
                const iso = previous.includes('.') ? parts.reverse().join('-') : previous;
                input.type = 'date';
                input.value = iso || today;
                if (!input.value) {
                    input.type = 'text';
                    input.value = previous;
                }
            }
            if (tag === 'DRAWING_NUMBER' && state.active !== state.sheets[0].id) input.disabled = true;
            inputs.set(tag, input);
            return input;
        }
        const names = [
            L('Drawing name'),
            L('Drawing number'),
            L('Material'),
            L('Drawing scale'),
            L('Mass'),
            L('Organization'),
        ];
        mainTags.forEach((tag, i) => {
            const input = field(tag);
            if (tag !== 'MATERIAL' && tag !== 'SCALE') {
                body.append(label(names[i], input));
                return;
            }
            const options =
                tag === 'MATERIAL'
                    ? materials
                    : [
                          '1:100',
                          '1:75',
                          '1:50',
                          '1:40',
                          '1:25',
                          '1:20',
                          '1:15',
                          '1:10',
                          '1:5',
                          '1:4',
                          '1:2,5',
                          '1:2',
                          '1:1',
                          '2:1',
                          '2,5:1',
                          '4:1',
                          '5:1',
                          '10:1',
                          '20:1',
                          '40:1',
                          '50:1',
                          '100:1',
                      ];
            body.append(editableChoice(names[i], input, options));
        });
        const signatures = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = L('Signatures');
        signatures.append(legend);
        const titles = [
            L('Developed by'),
            L('Checked by'),
            L('Approved by'),
            L('Norm control'),
            L('Technical control'),
        ];
        roles.forEach((role, i) => {
            const row = document.createElement('div');
            const person = field((role + '_BY') as TitleTag);
            person.placeholder = L('Surname / signature');
            const date = field((role + '_DATE') as TitleTag);
            date.setAttribute('aria-label', titles[i] + ' ' + L('Date'));
            row.append(label(titles[i], person), date);
            signatures.append(row);
        });
        body.append(signatures);
    }
    const decoration = element('sheet-defaults');
    decoration.hidden = inspecting;
    decoration.onclick = () => {
        try {
            defaults();
        } catch (e) {
            tell(errorMessage(e), true);
        }
    };
    /** @param {import('../../types.js').Point2} point */
    function openAt(point: import('../../types.js').Point2) {
        if (inspecting || !store.imported) return;
        try {
            if (sheetDocument(io.exportDxf()).containsTitle(point)) title();
        } catch (e) {
            tell(errorMessage(e), true);
        }
    }
    return {
        inspect,
        apply,
        decorate,
        manager,
        title,
        openAt,
        exportGeometry: () => sheetDocument(io.exportDxf()).geometry(),
    };
}
