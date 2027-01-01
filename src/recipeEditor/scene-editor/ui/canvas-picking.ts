import type { CanvasPick, SceneState } from '../types.js';
import type { Label, Point3, Status } from '../../types.js';
import { element } from '../../shared/core/dom.js';
import { documentSnapshot } from '../document/scene-document.js';

/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {Status} deps.status
 * @param {() => void} deps.redraw
 */
export function createCanvasPicking({
    state,
    L,
    status,
    redraw,
}: {
    state: SceneState;
    L: Label;
    status: Status;
    redraw: () => void;
}) {
    /** @type {'edge' | 'face'} */
    let topologyKind: 'edge' | 'face' = 'edge';
    /** @type {Map<Float32Array, {object:string, point:Point3, kind:'edge'|'face'}>} */
    const selected: Map<Float32Array, { object: string; point: Point3; kind: 'edge' | 'face' }> = new Map();

    let context = '';
    let singleFace = false;
    let previousMode = '';

    function updateTools() {
        const tool = state.canvasPick;
        element('canvas-pick-tools').hidden = !tool || !('regions' in tool) || singleFace;
        for (const [id, kind] of [
            ['pick-faces', 'face'],
            ['pick-edges', 'edge'],
        ]) {
            const button = element(id);
            button.setAttribute('aria-pressed', String(tool?.kind === kind));
            button.classList.toggle('active', tool?.kind === kind);
        }
        element('three-canvas').classList.toggle('picking-geometry', Boolean(tool));
        redraw();
    }

    function clear() {
        state.canvasPick = null;
        if (selected.size) status('');
        selected.clear();

        context = '';
        updateTools();
    }

    function busy() {
        return state.nativePreviewRequest || state.fileRequest || state.applyRequest;
    }

    /**
     * @param {'feature'|'face'|'chamfer'|'measure'} mode
     * @param {(selection: import('../types.js').CanvasTopologySelection & { object: string }) => void} [onPick]
     */
    function activateTopology(
        mode: 'feature' | 'face' | 'chamfer' | 'measure' = 'feature',
        onPick?: (selection: import('../types.js').CanvasTopologySelection & { object: string }) => void,
    ) {
        const revision = () => JSON.stringify([state.operation, state.recipeBase, documentSnapshot(state)]);
        const nextContext = revision();
        singleFace = mode === 'face';
        if (context !== nextContext) {
            if (selected.size) status('');
            selected.clear();
            context = nextContext;
            topologyKind = singleFace || mode === 'measure' ? 'face' : 'edge';
        } else if (previousMode !== mode) {
            // Changing the second distance must not discard the selected edges.
            for (const [region, pick] of selected) if (pick.kind !== 'edge') selected.delete(region);
            topologyKind = 'edge';
        }
        previousMode = mode;
        const entries = () => [...selected.values()];
        /** @type {Extract<CanvasPick, {kind: 'edge' | 'face'}>} */
        const tool: Extract<CanvasPick, { kind: 'edge' | 'face' }> = {
            kind: topologyKind,
            object: '',
            regions: [],
            faces: [],
            edges: [],
            pick(body, point, region) {
                if (busy() || state.canvasPick !== tool) return;
                if (!selected.delete(region)) {
                    if (mode === 'chamfer' && tool.object && tool.object !== body)
                        return status(L('Pick edges and a reference face on the same body.'), 'error');
                    if (mode !== 'measure' && tool.object !== body) selected.clear();
                    if (singleFace || (mode === 'measure' && selected.size === 2)) selected.clear();
                    if (mode === 'chamfer' && tool.kind === 'face') {
                        for (const [key, pick] of selected) if (pick.kind === 'face') selected.delete(key);
                    }
                    selected.set(region, { object: body, kind: tool.kind, point });
                }
                sync();
                redraw();
                const summary = [...new Set(entries().map((p) => p.object))];
                if (tool.edges.length) summary.push(L('Edges'), String(tool.edges.length));
                if (tool.faces.length) summary.push(L('Faces'), String(tool.faces.length));
                status(summary.join(' \u00b7 '));
                if (mode === 'measure' && onPick && selected.size) {
                    const selection = tool.selection();
                    if (selection) onPick(selection);
                }
            },
            reset() {
                selected.clear();
                sync();
                status('');
            },
            selection() {
                if (context !== revision() || state.canvasPick !== tool) {
                    if (state.canvasPick === tool) {
                        tool.reset();
                        redraw();
                    }
                    return;
                }
                const picks = entries();
                const [first, second] = picks;
                if (!first) return;
                if (mode === 'measure')
                    return { object: first.object, kind: first.kind, points: [first.point], ...(second && { second }) };
                const kind = mode === 'chamfer' ? 'edge' : tool.kind;
                const points = picks.filter((p) => p.kind === kind).map((p) => p.point);
                const reference = mode === 'chamfer' ? picks.find((p) => p.kind === 'face')?.point : undefined;
                return { object: first.object, kind, points, ...(reference && { reference }) };
            },
        };
        function sync() {
            tool.object = entries()[0]?.object ?? '';
            tool.regions = [...selected.keys()];
            tool.faces = [];
            tool.edges = [];
            for (const [region, pick] of selected) (pick.kind === 'edge' ? tool.edges : tool.faces).push(region);
        }
        sync();
        state.canvasPick = tool;
        for (const [id, kind] of [
            ['pick-faces', 'face'],
            ['pick-edges', 'edge'],
        ] as const) {
            element(id).onclick = () => {
                if (state.canvasPick !== tool || singleFace || tool.kind === kind || busy()) return;
                topologyKind = kind;
                if (mode === 'feature') tool.reset();
                tool.kind = kind;
                updateTools();
            };
        }
        updateTools();
    }

    /**
     * @param {'pivot' | 'position'} kind
     * @param {string} body
     * @param {(point: Point3) => void} receive
     */
    function activatePoint(kind: 'pivot' | 'position', body: string, receive: (point: Point3) => void) {
        if (!body) return status(L('Choose a body'), 'error');
        if (!state.view3d) return status(L('3D preview is unavailable. Build the extension to enable it.'), 'error');
        /** @type {CanvasPick} */
        const tool: CanvasPick = {
            kind,
            object: body,
            pick(point) {
                if (busy()) return;
                clear();
                status('');
                receive(point);
            },
        };
        state.canvasPick = tool;
        updateTools();
        status(L(kind === 'pivot' ? 'Pick the base point on the body.' : 'Pick the destination on the model.'));
    }

    return { activateTopology, activatePoint, clear };
}
