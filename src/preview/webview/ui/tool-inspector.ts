import type { CamLibraryTool, CamTool } from '../../../../types/protocol/preview.js';

function matchTool(entries: CamLibraryTool[], code: string, fanucTurning: boolean) {
    if (!code) return;
    const digits = /^T?\s*(\d+)$/i.exec(code)?.[1];
    const number = digits && fanucTurning && digits.length === 4 ? digits.slice(0, 2) : digits;
    const matches = entries.filter(({ tool }) =>
        number ? tool.number === Number(number) : tool.name.trim().toLowerCase() === code.toLowerCase(),
    );
    return matches.length === 1 ? matches[0] : undefined;
}

export function toolInspector(
    viewport: HTMLElement,
    turning: boolean,
    fanucTurning: boolean,
    show: (tool?: CamTool) => void,
    load: () => void,
) {
    const labels = document.body.dataset;
    const panel = document.createElement('div');
    panel.className = 'preview-inspector tool-inspector';
    const toggle = document.createElement('button');
    toggle.textContent = labels.tool ?? 'Tool';
    toggle.setAttribute('aria-pressed', 'false');
    const picker = document.createElement('select');
    picker.setAttribute('aria-label', labels.toolLibrary ?? 'Tool Library');
    const note = document.createElement('span');
    note.setAttribute('role', 'status');
    panel.append(toggle, picker, note);
    panel.onclick = (event) => event.stopPropagation();
    viewport.append(panel);
    let entries: CamLibraryTool[] = [];
    let code = '';
    let enabled = false;
    let loaded = false;
    let busy = false;
    const overrides = new Map<string, string>();
    function update() {
        toggle.setAttribute('aria-pressed', String(enabled));
        picker.hidden = !enabled || !entries.length;
        note.hidden = !enabled || !!entries.length;
        const key = overrides.get(code);
        const selected = key ? entries.find((entry) => entry.key === key) : matchTool(entries, code, fanucTurning);
        if (picker.options.length) {
            picker.options[0].text =
                selected && !key
                    ? (labels.autoTool ?? 'Auto') + ' · ' + selected.tool.name
                    : (labels.chooseTool ?? 'Choose tool…');
            picker.value = key ?? '';
            picker.title = picker.selectedOptions[0]?.text ?? '';
        }
        show(enabled ? selected?.tool : undefined);
    }
    toggle.onclick = () => {
        enabled = !enabled;
        if (enabled && !loaded && !busy) {
            busy = true;
            note.textContent = labels.loading ?? '';
            load();
        }
        update();
    };
    picker.onchange = () => {
        if (picker.value) overrides.set(code, picker.value);
        else overrides.delete(code);
        update();
    };
    update();
    return {
        motion(tool: string | undefined) {
            const next = tool?.trim() ?? '';
            if (next === code) return;
            code = next;
            update();
        },
        receive(tools: CamLibraryTool[], error?: string) {
            busy = false;
            entries = tools.filter((item) => item.kind === (turning ? 'turning' : 'milling'));
            loaded = entries.length > 0;
            note.textContent = error || labels.noTools || 'No matching tools';
            note.title = note.textContent;
            picker.replaceChildren(new Option('', ''));
            for (const { key, tool } of entries) picker.add(new Option('T' + tool.number + ' · ' + tool.name, key));
            update();
        },
    };
}
