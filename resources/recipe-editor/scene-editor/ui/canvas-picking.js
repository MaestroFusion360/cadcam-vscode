// @ts-check
/** @import { CanvasPick, SceneState } from '../types.js' */
/** @import { Label, Point3, Status } from '../../types.js' */
import { element } from '../../js/core/dom.js';
import { documentSnapshot } from '../document/scene-document.js';

/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {Status} deps.status
 * @param {() => void} deps.redraw
 */
export function createCanvasPicking({ state, L, status, redraw }) {
    /** @type {'edge' | 'face'} */
    let topologyKind = 'edge';
    /** @type {Map<Float32Array, Point3>} */
    const selected = new Map();
    let object = '';
    let context = '';

    function updateTools() {
        const tool = state.canvasPick;
        element('canvas-pick-tools').hidden = tool?.kind !== 'face' && tool?.kind !== 'edge';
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
        object = '';
        context = '';
        updateTools();
    }

    function busy() {
        return state.nativePreviewRequest || state.fileRequest || state.applyRequest;
    }

    function activateTopology() {
        const nextContext = JSON.stringify([state.recipeBase, documentSnapshot(state)]);
        if (context !== nextContext) {
            selected.clear();
            object = '';
            context = nextContext;
        }
        /** @type {Extract<CanvasPick, {kind: 'edge' | 'face'}>} */
        const tool = {
            kind: topologyKind,
            object,
            regions: [...selected.keys()],
            pick(body, point, region) {
                if (busy()) return;
                if (object !== body) selected.clear();
                if (!selected.delete(region)) selected.set(region, point);
                object = tool.object = selected.size ? body : '';
                tool.regions = [...selected.keys()];
                redraw();
                status(
                    selected.size
                        ? [object, L(tool.kind === 'face' ? 'Faces' : 'Edges'), selected.size].join(' · ')
                        : '',
                );
            },
            reset() {
                selected.clear();
                object = tool.object = '';
                tool.regions = [];
                status('');
            },
            selection() {
                if (context !== JSON.stringify([state.recipeBase, documentSnapshot(state)])) {
                    tool.reset();
                    redraw();
                    return;
                }
                if (selected.size) return { object, kind: tool.kind, points: [...selected.values()] };
            },
        };
        state.canvasPick = tool;
        for (const [id, kind] of /** @type {const} */ ([
            ['pick-faces', 'face'],
            ['pick-edges', 'edge'],
        ])) {
            element(id).onclick = () => {
                if (tool.kind === kind || busy()) return;
                topologyKind = kind;
                selected.clear();
                object = '';
                status('');
                activateTopology();
            };
        }
        updateTools();
    }

    /**
     * @param {'pivot' | 'position'} kind
     * @param {string} body
     * @param {(point: Point3) => void} receive
     */
    function activatePoint(kind, body, receive) {
        if (!body) return status(L('Choose a body'), 'error');
        if (!state.view3d) return status(L('3D preview is unavailable. Build the extension to enable it.'), 'error');
        /** @type {CanvasPick} */
        const tool = {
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
