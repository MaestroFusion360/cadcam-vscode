import { randomUUID } from 'node:crypto';
import { type ServerResponse } from 'node:http';
export interface WebMessage {
    type: string;
    id?: number;
    error?: string;
    meshes?: unknown[];
    language?: string;
    action?: string;
    arcType?: unknown;
    diagnostic?: boolean;
    properties?: unknown;
}
export function isWebMessage(value: unknown): value is WebMessage {
    return (
        !!value &&
        typeof value === 'object' &&
        'type' in value &&
        typeof value.type === 'string' &&
        value.type.length > 0
    );
}

export function acceptsMessage(view: string, value: unknown) {
    if (view === 'cutting' && value === 'load') return true;
    if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof ArrayBuffer) return false;
    if (view === 'cutting' || view === 'tool-library')
        return 'action' in value && typeof value.action === 'string' && value.action.length > 0;
    return isWebMessage(value);
}

export interface Panel {
    webview: { html: string };
    dispose(): void;
}
export interface Session {
    id: string;
    view: string;
    queue: string[];
    sse?: ServerResponse;
    panel?: Panel;
    onMessage: (message: unknown) => void | Promise<void>;
    send: (message: unknown) => void;
}
export const sessions = new Map<string, Session>();
function encode(value: unknown): unknown {
    if (value instanceof ArrayBuffer) return { __devBytes: Buffer.from(value).toString('base64') };
    if (ArrayBuffer.isView(value))
        return { __devBytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
    if (Array.isArray(value)) return value.map(encode);
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]));
    return value;
}
export function sendSse(session: Session, payload: unknown) {
    const data = 'data: ' + JSON.stringify(encode(payload)) + '\n\n';
    if (session.sse) session.sse.write(data);
    else session.queue.push(data);
}
export const session = (id: string | null) => sessions.get(id ?? '');

function adapterScript(id: string) {
    return `<script src="/__dev/adapter.js?session=${id}"></script>`;
}
export function prepareHtml(html: string, id: string) {
    return html
        .replace(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/gi, '')
        .replace(/<\/head>/i, adapterScript(id) + '</head>');
}

export function createSession(view: string) {
    const id = randomUUID();
    const state: Session = {
        id,
        view,
        queue: [],
        sse: undefined,
        onMessage: () => {},
        panel: undefined,
        send: () => {},
    };
    sessions.set(id, state);
    state.send = (value) => sendSse(state, { type: '__host', data: value });
    return state;
}

export function reviveJson(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(reviveJson);
    if (value && typeof value === 'object') {
        if ('__devBytes' in value && typeof value.__devBytes === 'string') {
            const bytes = Buffer.from(value.__devBytes, 'base64');
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        }
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reviveJson(v)]));
    }
    return value;
}
