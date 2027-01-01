// Shared by the browser and VS Code bundles. Keep engine text out of HTML.
export {};
const notices = new Map<string, { id: string; remove: () => void }>();
window.addEventListener('message', ({ data }) => {
    if (data?.type !== 'operationDiagnostic' || typeof data.operation !== 'string' || !data.labels) return;
    const { operation, state, id, labels, elapsed, detail } = data;
    const existing = notices.get(operation);
    if (state === 'done') {
        if (existing && existing.id === id) existing.remove();
        return;
    }
    existing?.remove();
    let stack = document.getElementById('operation-notices');
    if (!stack) {
        stack = document.createElement('aside');
        stack.id = 'operation-notices';
        Object.assign(stack.style, {
            position: 'fixed',
            bottom: '14px',
            right: '14px',
            zIndex: '10000',
            display: 'grid',
            gap: '6px',
            maxHeight: '60vh',
            overflow: 'auto',
            width: 'min(420px, 90vw)',
        });
        document.body.append(stack);
    }
    const card = document.createElement('section');
    card.setAttribute('role', 'status');
    Object.assign(card.style, {
        padding: '10px',
        background: 'var(--vscode-notifications-background, #252526)',
        color: 'var(--vscode-notifications-foreground, #eee)',
        border: '1px solid var(--vscode-panel-border, #555)',
        borderLeft:
            '3px solid ' +
            (state === 'error' ? 'var(--vscode-errorForeground, #f48771)' : 'var(--vscode-focusBorder, #3794ff)'),
        overflowWrap: 'anywhere',
    });
    const title = document.createElement('strong');
    const start = performance.now() - elapsed;
    const update = () => {
        title.textContent = operation + ' · ' + ((performance.now() - start) / 1000).toFixed(1) + ' s';
    };
    update();
    const timer = state === 'running' ? window.setInterval(update, 1000) : undefined;
    function remove() {
        window.clearInterval(timer);
        card.remove();
        notices.delete(operation);
        if (!stack?.childElementCount) stack?.remove();
    }
    notices.set(operation, { id, remove });
    stack.append(card);
    const button = (label: string, action: () => void) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.onclick = action;
        Object.assign(b.style, {
            width: 'auto',
            margin: '6px 6px 0 0',
            padding: '3px 7px',
            cursor: 'pointer',
            background: 'var(--vscode-button-secondaryBackground, #454545)',
            color: 'inherit',
            border: 'none',
        });
        card.append(b);
        return b;
    };
    card.append(title, document.createElement('br'));
    if (state === 'running') card.append(labels.running + ' ');
    else {
        const text = document.createElement('textarea');
        text.readOnly = true;
        text.value = operation + ' · ' + elapsed + ' ms\n' + detail;
        text.hidden = true;
        Object.assign(text.style, {
            width: '100%',
            height: '120px',
            boxSizing: 'border-box',
            background: 'var(--vscode-input-background,#333)',
            color: 'inherit',
        });
        card.append(String(detail).split('\n')[0].slice(0, 120), document.createElement('br'), text);
        button(labels.details, () => {
            text.hidden = !text.hidden;
        });
        const copy = button(labels.copy, async () => {
            try {
                await navigator.clipboard.writeText(text.value);
                copy.textContent = labels.copied;
            } catch {
                text.hidden = false;
                text.focus();
                text.select();
            }
        });
    }
    button(labels.close, remove);
});
