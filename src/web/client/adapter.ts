export {};
const script = document.currentScript as HTMLScriptElement;
const session = new URL(script.src).searchParams.get('session')!;
const key = 'cadcam.devweb:' + session;
let state: unknown;
try {
    state = JSON.parse(localStorage.getItem(key) || 'null');
} catch {
    /* Storage is optional. */
}
function revive(value: unknown): unknown {
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value;
    if (Array.isArray(value)) return value.map(revive);
    if (value && typeof value === 'object') {
        if ('__devBytes' in value && typeof value.__devBytes === 'string') {
            const bin = atob(value.__devBytes);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return bytes.buffer;
        }
        const out: Record<string, unknown> = {};
        for (const k in value) out[k] = revive((value as Record<string, unknown>)[k]);
        return out;
    }
    return value;
}
function encode(value: unknown): unknown {
    if (value instanceof ArrayBuffer) return { __devBytes: btoa(String.fromCharCode(...new Uint8Array(value))) };
    if (ArrayBuffer.isView(value))
        return {
            __devBytes: btoa(String.fromCharCode(...new Uint8Array(value.buffer, value.byteOffset, value.byteLength))),
        };
    if (Array.isArray(value)) return value.map(encode);
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const k in value) out[k] = encode((value as Record<string, unknown>)[k]);
        return out;
    }
    return value;
}
const api = {
    getState: () => state ?? undefined,
    setState: (next: unknown) => {
        state = next;
        try {
            localStorage.setItem(key, JSON.stringify(encode(next)));
        } catch {
            /* Storage is optional. */
        }
        return next;
    },
    postMessage: (message: unknown) => {
        fetch('/__dev/message?session=' + encodeURIComponent(session), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(encode(message)),
        }).catch((error) => console.error('dev:web message', error));
    },
};
Object.assign(window, { acquireVsCodeApi: () => api });
const style = document.createElement('style');
declare const adapterCss: string;
style.textContent = adapterCss;
document.head.append(style);
const source = new EventSource('/__dev/events?session=' + encodeURIComponent(session));
let sseFailed = false;
source.onerror = () => {
    if (sseFailed) return;
    sseFailed = true;
    setTimeout(() => location.reload(), 600);
};
source.onmessage = (event) => {
    let message;
    try {
        message = JSON.parse(event.data, (_key, value) => revive(value));
    } catch {
        return;
    }
    if (message && message.type === '__reload') {
        location.reload();
        return;
    }
    if (message && message.type === '__host') {
        window.dispatchEvent(new MessageEvent('message', { data: message.data }));
    } else {
        window.dispatchEvent(new MessageEvent('message', { data: message }));
    }
};
