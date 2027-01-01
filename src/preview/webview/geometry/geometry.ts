import { sectionControl } from './section.js';
import { traceToolMesh } from './trace-tool.js';
import { toolOrientationMatrix, toolPoseMatrix } from './tool-pose.js';
import { orbitTrace } from './trace-orbit.js';
import type { CamTool } from '../../../../types/protocol/preview.js';
import * as THREE from '../three-view.js';
import { raster } from './raster.js';
import { orientCadView, viewCube } from './view-cube.js';
import { readPreviewResource, runPreviewTask } from '../workers/worker-task.js';

type ViewOrientation = 'iso' | 'xy' | 'xz' | 'yz';

export type CameraStateValue = {
    position: number[];
    target: number[];
    up?: number[];
    zoom: number;
    halfWidth: number;
    halfHeight: number;
};

type CameraState = { initial?: CameraStateValue; save: (value: CameraStateValue) => void };

type TraceDiagnostic = { line?: number; message: string };

type TraceData = {
    rapid: ArrayBuffer;
    cutting: ArrayBuffer;
    progress: ArrayBuffer;
    lines?: ArrayBuffer;
    toolOrientations?: ArrayBuffer;
    diagnosticEntries?: TraceDiagnostic[];
};

type Rgb = [number, number, number];
type Bounds = [Rgb, Rgb];

type MeshGroup = { start: number; count: number; color?: Rgb };

type WorkerMesh = {
    position: Float32Array;
    normal?: Float32Array;
    index?: Uint32Array;
    color?: Float32Array;
    opacity?: number;
    groups?: MeshGroup[];
    bounds: Bounds;
};

type RenderableObject = THREE.Object3D & {
    geometry?: { dispose(): void } | null;
    material?: THREE.Material | THREE.Material[] | null;
};

type ModelView = {
    draw: () => void;
    clip: (plane?: THREE.Plane) => void;
    camera: THREE.OrthographicCamera;
    canvas: HTMLCanvasElement;
    setOrientation: (value: ViewOrientation) => void;
    rotate: (dx: number, dy: number) => void;
    fit: () => void;
    zoom: (factor: number) => void;
    capture: () => HTMLCanvasElement;
    dispose: () => void;
};

type TraceViewMethods = {
    motionCount: number;
    setTool: (tool?: CamTool) => void;
    range: (start: number, end: number) => void;
    dashed: (enabled: boolean) => void;
    style: (feed: string, rapidColor: string, diagnostics: boolean) => void;
    focusLine: (lineNumber: number) => number | undefined;
    pick: (event: { clientX: number; clientY: number }) => number | undefined;
    seek: (index: number) => number | undefined;
    showRapid: (value: boolean) => void;
};

type TraceViewer = ModelView & TraceViewMethods;

type SolidViewMethods = { setWireframe: (enabled: boolean) => Promise<void> };

type SolidViewer = ModelView & SolidViewMethods;

type TraceLineMaterial = THREE.LineBasicMaterial | THREE.LineDashedMaterial;
type TraceLine = THREE.LineSegments<THREE.BufferGeometry, TraceLineMaterial>;

const directions: Record<ViewOrientation, number[]> = {
    iso: [1, -1, 1],
    xy: [0, 0, 1],
    xz: [0, -1, 0],
    yz: [1, 0, 0],
};

function color(name: string, fallback: string): string {
    return getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;
}

function hasGeometryOrMaterial(object: THREE.Object3D): object is RenderableObject {
    return 'geometry' in object || 'material' in object;
}

function disposeObjects(root: THREE.Object3D) {
    const materials: Set<THREE.Material> = new Set();
    root.traverse((object) => {
        if (!hasGeometryOrMaterial(object)) return;
        object.geometry?.dispose();
        for (const item of Array.isArray(object.material) ? object.material : [object.material]) {
            if (item) materials.add(item);
        }
    });
    for (const material of materials) material.dispose();
}

// A webview displays one document. Keep its GPU context across Refresh and release it on unload.

let documentRenderer: THREE.WebGLRenderer | undefined;

function releaseRenderer() {
    documentRenderer?.dispose();
    documentRenderer?.forceContextLoss();
    documentRenderer?.domElement.remove();
    documentRenderer = undefined;
}

function rendererForDocument(): THREE.WebGLRenderer {
    if (!documentRenderer) {
        documentRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        documentRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        documentRenderer.domElement.className = 'geometry';
        window.addEventListener('pagehide', releaseRenderer, { once: true });
    }
    return documentRenderer;
}

function modelViewer(
    viewport: HTMLElement,
    model: THREE.Object3D,
    initialView: ViewOrientation,
    navigation: 'model' | 'trace' | 'planes',
    cameraState?: CameraState,
): ModelView {
    const bounds = new THREE.Box3().setFromObject(model);
    const center = bounds.getCenter(new THREE.Vector3());
    const extent = bounds.getSize(new THREE.Vector3());
    const radius = Math.max(extent.length() / 2, 0.001);
    const corners = [-0.5, 0.5].flatMap((x) =>
        [-0.5, 0.5].flatMap((y) => [-0.5, 0.5].map((z) => new THREE.Vector3(x, y, z).multiply(extent))),
    );
    model.position.sub(center);
    const scene = new THREE.Scene();
    scene.add(model, new THREE.HemisphereLight(0xffffff, 0x64748b, 2));
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, radius * 0.001, radius * 100);
    camera.up.set(0, 0, 1);
    const light = new THREE.DirectionalLight(0xffffff, 2.4);
    light.position.set(1, 2, 4);
    camera.add(light);
    scene.add(camera);

    let renderer: THREE.WebGLRenderer;
    let controls: THREE.OrbitControls<THREE.OrthographicCamera>;
    let cube: ReturnType<typeof viewCube> | undefined;
    let observer: ResizeObserver | undefined;
    let frame: number | undefined;
    let halfWidth = radius;
    let halfHeight = radius;
    const direction = new THREE.Vector3();
    const inverse = new THREE.Quaternion();
    const projected = new THREE.Vector3();
    const draw = () => {
        if (frame !== undefined) return;
        frame = requestAnimationFrame(() => {
            frame = undefined;
            renderer.render(scene, camera);
            cube?.draw(camera);
            cameraState?.save({
                position: camera.position.toArray(),
                target: controls.target.toArray(),
                up: navigation === 'trace' ? camera.up.toArray() : undefined,
                zoom: camera.zoom,
                halfWidth,
                halfHeight,
            });
        });
    };
    function resize() {
        const width = Math.max(viewport.clientWidth, 1);
        const height = Math.max(viewport.clientHeight, 1);
        const half = 1.12 * Math.max((halfWidth * height) / width, halfHeight);
        camera.left = (-half * width) / height;
        camera.right = -camera.left;
        camera.top = half;
        camera.bottom = -half;
        camera.updateProjectionMatrix();
        renderer.setSize(width, height, false);
        draw();
    }
    function orient(preserveUp = false) {
        if (!preserveUp) camera.up.set(0, 0, 1);
        orientCadView(controls, direction, { center: new THREE.Vector3(), distance: radius * 3, zoom: 1 });
        if (navigation === 'planes') {
            inverse.copy(camera.quaternion).invert();
            halfWidth = halfHeight = radius * 0.01;
            for (const corner of corners) {
                projected.copy(corner).applyQuaternion(inverse);
                halfWidth = Math.max(halfWidth, Math.abs(projected.x));
                halfHeight = Math.max(halfHeight, Math.abs(projected.y));
            }
        }
        resize();
    }
    function setOrientation(value: ViewOrientation) {
        direction.fromArray(directions[value]);
        orient();
    }
    function rotate(dx: number, dy: number) {
        if (navigation === 'trace') {
            orbitTrace(camera, controls.target, dx, dy);
            draw();
        } else if (navigation === 'model') {
            controls.rotateLeft(dx);
            controls.rotateUp(dy);
        }
    }
    function dispose() {
        if (frame !== undefined) cancelAnimationFrame(frame);
        observer?.disconnect();
        controls?.dispose();
        cube?.dispose();
        disposeObjects(model);
        renderer?.renderLists.dispose();
        renderer?.domElement.remove();
    }
    try {
        renderer = rendererForDocument();
        viewport.replaceChildren(renderer.domElement);
        controls = new THREE.OrbitControls(camera, renderer.domElement);
        controls.minZoom = 0.05;
        controls.maxZoom = 150;
        if (navigation === 'planes') {
            // Match the MLightCAD drawing viewport's wheel and pinch zoom.
            controls.zoomSpeed = 5;
            controls.zoomToCursor = true;
            controls.enableRotate = false;
            controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
            controls.touches.ONE = THREE.TOUCH.PAN;
            controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
        } else {
            // Trace gestures share the canvas with OrbitControls pan, zoom and pointer capture.
            if (navigation === 'trace') controls.enableRotate = false;
            cube = viewCube(
                viewport,
                (position: { x: number; y: number; z: number }) => {
                    direction.set(position.x, position.y, position.z);
                    orient();
                },
                (x: number, y: number) => rotate(x * 0.012, y * 0.012),
            );
        }
        controls.addEventListener('change', draw);
        setOrientation(initialView);
        const initialCamera = cameraState?.initial;
        if (initialCamera) {
            camera.position.fromArray(initialCamera.position);
            controls.target.fromArray(initialCamera.target);
            if (navigation === 'trace' && initialCamera.up) camera.up.fromArray(initialCamera.up);
            camera.zoom = initialCamera.zoom;
            halfWidth = initialCamera.halfWidth;
            halfHeight = initialCamera.halfHeight;
            controls.update();
            resize();
        }
        observer = new ResizeObserver(resize);
        observer.observe(viewport);
    } catch (error) {
        dispose();
        releaseRenderer();
        throw error;
    }
    return {
        draw,
        clip(plane) {
            renderer.clippingPlanes = plane ? [plane] : [];
        },
        camera,
        canvas: renderer.domElement,
        setOrientation,
        rotate,
        fit() {
            direction.copy(camera.position).sub(controls.target).normalize();
            orient(true);
        },
        zoom(factor: number) {
            camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom);
            camera.updateProjectionMatrix();
            draw();
        },
        capture() {
            const size = renderer.getSize(new THREE.Vector2());
            const pixelRatio = renderer.getPixelRatio();
            const { canvas, context, scale } = raster(size.x, size.y, 3, renderer.capabilities.maxTextureSize);
            try {
                renderer.setPixelRatio(scale);
                renderer.render(scene, camera);
                context.drawImage(renderer.domElement, 0, 0, size.x, size.y);
            } finally {
                renderer.setPixelRatio(pixelRatio);
                draw();
            }
            return canvas;
        },
        dispose,
    };
}

function isRgb(value: unknown): value is Rgb {
    return Array.isArray(value) && value.length === 3 && value.every((component) => typeof component === 'number');
}

function isBounds(value: unknown): value is Bounds {
    return Array.isArray(value) && value.length === 2 && value.every(isRgb);
}

function isMeshGroup(value: unknown): value is MeshGroup {
    if (typeof value !== 'object' || value === null) return false;
    if (!('start' in value) || typeof value.start !== 'number') return false;
    if (!('count' in value) || typeof value.count !== 'number') return false;
    if ('color' in value && value.color !== undefined && !isRgb(value.color)) return false;
    return true;
}

function isWorkerMesh(value: unknown): value is WorkerMesh {
    if (typeof value !== 'object' || value === null) return false;
    if (!('position' in value) || !(value.position instanceof Float32Array)) return false;
    if (!('bounds' in value) || !isBounds(value.bounds)) return false;
    if ('normal' in value && value.normal !== undefined && !(value.normal instanceof Float32Array)) return false;
    if ('index' in value && value.index !== undefined && !(value.index instanceof Uint32Array)) return false;
    if ('color' in value && value.color !== undefined && !(value.color instanceof Float32Array)) return false;
    if ('opacity' in value && value.opacity !== undefined && typeof value.opacity !== 'number') return false;
    if (
        'groups' in value &&
        value.groups !== undefined &&
        (!Array.isArray(value.groups) || !value.groups.every(isMeshGroup))
    )
        return false;
    return true;
}

function isWorkerMeshes(value: unknown): value is WorkerMesh[] {
    return Array.isArray(value) && value.every(isWorkerMesh);
}

function isFloat32ArrayList(value: unknown): value is Float32Array[] {
    return Array.isArray(value) && value.every((item) => item instanceof Float32Array);
}

export async function solidViewer(
    viewport: HTMLElement,
    format: string,
    data: ArrayBuffer,
    signal: AbortSignal,
    cameraState?: CameraState,
): Promise<SolidViewer> {
    let result: unknown;
    try {
        const wasm =
            format === 'step'
                ? await readPreviewResource(new URL('../../../../afr/occt-wasm.wasm', import.meta.url), signal)
                : undefined;
        result = await runPreviewTask(format, { data, wasm }, wasm ? [data, wasm] : [data], signal);
    } catch (error) {
        signal.throwIfAborted();
        throw new Error(document.body.dataset[format === 'step' ? 'stepError' : 'stlError'], { cause: error });
    }
    signal.throwIfAborted();
    if (!isWorkerMeshes(result)) throw new Error('Invalid preview mesh data');
    const meshes = result;
    const model = new THREE.Group();
    const surfaces = new THREE.Group();
    model.add(surfaces);
    const materials: Map<string, THREE.MeshStandardMaterial> = new Map();
    const defaultRgb: Rgb = [0.65, 0.72, 0.82];
    function material(rgb: Rgb | undefined, vertexColors: boolean, opacity: number = 1): THREE.MeshStandardMaterial {
        const key = JSON.stringify([rgb, vertexColors, opacity]);
        const existing = materials.get(key);
        if (existing) return existing;
        const created = new THREE.MeshStandardMaterial({
            color: vertexColors ? 0xffffff : new THREE.Color(...(rgb ?? defaultRgb)),
            vertexColors,
            opacity,
            transparent: opacity < 1,
            roughness: 0.65,
            side: THREE.DoubleSide,
        });
        materials.set(key, created);
        return created;
    }
    for (const { position, normal, index, color, opacity, groups, bounds } of meshes) {
        const geometry = new THREE.BufferGeometry();
        const [min, max] = bounds.map((corner) => new THREE.Vector3(...corner));
        const box = new THREE.Box3(min, max);
        geometry.boundingBox = box;
        geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
        geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
        if (index) geometry.setIndex(new THREE.BufferAttribute(index, 1));
        if (normal) geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
        else geometry.computeVertexNormals();
        if (color) geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
        let appearance: THREE.MeshStandardMaterial | THREE.MeshStandardMaterial[];
        if (!groups) appearance = material(undefined, Boolean(color), opacity);
        else if (groups.length === 1) appearance = material(groups[0].color, false);
        else {
            const faces: THREE.MeshStandardMaterial[] = [];
            for (const { start, count, color: rgb } of groups) {
                const face = material(rgb, false);
                let slot = faces.indexOf(face);
                if (slot < 0) slot = faces.push(face) - 1;
                geometry.addGroup(start, count, slot);
            }
            appearance = faces;
        }
        surfaces.add(new THREE.Mesh(geometry, appearance));
    }
    const view = modelViewer(viewport, model, 'iso', 'model', cameraState);
    const removeSection = format === 'step' ? sectionControl(viewport, model, meshes, view.draw, view.clip) : undefined;
    let wireframe: THREE.Group | undefined;
    let edgeTask: AbortController | undefined;
    return {
        ...view,
        dispose() {
            edgeTask?.abort();
            removeSection?.();
            view.dispose();
        },
        async setWireframe(enabled: boolean) {
            if (enabled && !wireframe) {
                edgeTask = new AbortController();
                const current = edgeTask;
                const edgeInput = meshes.map(({ position, index }) => ({ position, index }));
                const abort = () => current.abort();
                signal.addEventListener('abort', abort, { once: true });
                try {
                    const edges: unknown = await runPreviewTask('edges', { data: edgeInput }, [], current.signal);
                    if (current.signal.aborted) return;
                    if (!isFloat32ArrayList(edges)) throw new Error('Invalid preview edge data');
                    wireframe = new THREE.Group();
                    const line = new THREE.LineBasicMaterial({ color: color('--vscode-charts-blue', '#59bce3') });
                    for (const [index, positions] of edges.entries()) {
                        const geometry = new THREE.BufferGeometry();
                        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
                        const surface = surfaces.children[index];
                        if (surface instanceof THREE.Mesh) geometry.boundingSphere = surface.geometry.boundingSphere;
                        wireframe.add(new THREE.LineSegments(geometry, line));
                    }
                    model.add(wireframe);
                } catch (error) {
                    if (current.signal.aborted) return;
                    throw error;
                } finally {
                    signal.removeEventListener('abort', abort);
                    if (edgeTask === current) edgeTask = undefined;
                }
            } else if (!enabled) {
                edgeTask?.abort();
            }
            surfaces.visible = !enabled;
            if (wireframe) wireframe.visible = enabled;
            view.draw();
        },
    };
}

function traceLine(points: Float64Array, origin: number[], colorValue: string): TraceLine {
    const geometry = new THREE.BufferGeometry();
    const positions = Float32Array.from(points, (value, index) => value - origin[index % 3]);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: colorValue }));
}

export function traceViewer(
    viewport: HTMLElement,
    trace: TraceData,
    initialView: ViewOrientation,
    showRapid: boolean,
    fixedPlanes: boolean = false,
    cameraState?: CameraState,
): TraceViewer {
    const rapid = new Float64Array(trace.rapid);
    const cutting = new Float64Array(trace.cutting);
    const bounds = new THREE.Box3();
    const point = new THREE.Vector3();
    for (const points of [rapid, cutting]) {
        for (let index = 0; index < points.length; index += 3) {
            bounds.expandByPoint(point.fromArray(points, index));
        }
    }
    const center = bounds.getCenter(point).toArray();
    const group = new THREE.Group();
    const rapidLine = rapid.length ? traceLine(rapid, center, color('--vscode-charts-orange', '#d98b36')) : undefined;
    const cuttingLine = cutting.length
        ? traceLine(cutting, center, color('--vscode-charts-blue', '#347dd6'))
        : undefined;
    if (rapidLine) {
        rapidLine.visible = showRapid;
        group.add(rapidLine);
    }
    if (cuttingLine) group.add(cuttingLine);
    const progress = new Uint32Array(trace.progress ?? 0);
    const motionCount = Math.max(0, progress.length / 2 - 1);
    const lines = trace.lines ? new Uint32Array(trace.lines) : new Uint32Array(0);
    const paths: (TraceLine | undefined)[] = [rapidLine, cuttingLine];
    const byLine: Map<number, number | number[]> = new Map();
    const warnings: Set<number | undefined> = new Set(
        (trace.diagnosticEntries ?? []).map((item) => item.line).filter(Boolean),
    );
    const base = paths.map((line) => line?.material.color.clone());
    const warning = new THREE.Color('#ff4141');
    const selected = new THREE.Color('#ffdd33');
    let activeLine: number | undefined;
    let showWarnings = true;
    function paint(i: number, partial: boolean = false) {
        const channel = progress[i * 2 + 2] > progress[i * 2] ? 0 : 1;
        const line = paths[channel];
        if (!line) return;
        const attr = line.geometry.attributes.color;
        if (!(attr instanceof THREE.BufferAttribute)) return;
        const baseTint = base[channel];
        if (!baseTint) return;
        const tint =
            activeLine && lines[i] === activeLine
                ? selected
                : showWarnings && warnings.has(lines[i])
                  ? warning
                  : baseTint;
        if (partial) {
            const start = progress[i * 2 + channel];
            attr.addUpdateRange(start * 3, (progress[i * 2 + 2 + channel] - start) * 3);
        }
        for (let v = progress[i * 2 + channel]; v < progress[i * 2 + 2 + channel]; v++)
            attr.setXYZ(v, tint.r, tint.g, tint.b);
    }
    function repaint() {
        for (const line of paths)
            if (line?.geometry.attributes.color instanceof THREE.BufferAttribute)
                line.geometry.attributes.color.clearUpdateRanges();
        for (let i = 0; i < lines.length; i++) paint(i);
        for (const line of paths) if (line) line.geometry.attributes.color.needsUpdate = true;
    }
    if (lines.length) {
        for (const line of paths)
            if (line) {
                line.material.vertexColors = true;
                line.material.color.set(0xffffff);
                line.geometry.setAttribute(
                    'color',
                    new THREE.BufferAttribute(new Float32Array(line.geometry.attributes.position.count * 3), 3),
                );
            }
        for (let i = 0; i < lines.length; i++) {
            if (!lines[i]) continue;
            const prev = byLine.get(lines[i]);
            if (prev === undefined) byLine.set(lines[i], i);
            else if (typeof prev === 'number') byLine.set(lines[i], [prev, i]);
            else prev.push(i);
        }
        repaint();
    }
    let marker: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | undefined;
    if (motionCount) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
        marker = new THREE.Points(
            geometry,
            new THREE.PointsMaterial({ color: color('--vscode-charts-yellow', '#e9c447'), size: 7, depthTest: false }),
        );
        marker.visible = false;
        marker.frustumCulled = false;
        group.add(marker);
    }
    const view = modelViewer(viewport, group, initialView, fixedPlanes ? 'planes' : 'trace', cameraState);
    let silhouette: THREE.Mesh | undefined;
    let activeTool: CamTool | undefined;
    let currentPosition = 0;
    function applyToolPose(index: number) {
        if (!silhouette || !marker) return;
        // EGP hides the tool at the start-of-program position.
        silhouette.visible = index > 0 && marker.visible;
        if (!silhouette.visible) return;
        const motion = Math.max(0, Math.min(motionCount - 1, index - 1));
        const orientation =
            silhouette.userData.milling && trace.toolOrientations
                ? toolOrientationMatrix(trace.toolOrientations, motion)
                : undefined;
        if (orientation) {
            const pose = toolPoseMatrix(orientation, marker.position);
            silhouette.matrixAutoUpdate = false;
            silhouette.matrix.set(
                pose[0],
                pose[1],
                pose[2],
                pose[3],
                pose[4],
                pose[5],
                pose[6],
                pose[7],
                pose[8],
                pose[9],
                pose[10],
                pose[11],
                pose[12],
                pose[13],
                pose[14],
                pose[15],
            );
            silhouette.matrixWorldNeedsUpdate = true;
            return;
        }
        silhouette.matrixAutoUpdate = true;
        silhouette.quaternion.identity();
        silhouette.position.copy(marker.position);
    }
    function setTool(tool?: CamTool) {
        if (tool === activeTool) return;
        if (silhouette) {
            group.remove(silhouette);
            disposeObjects(silhouette);
            silhouette = undefined;
        }
        activeTool = tool;
        if (tool && marker) {
            silhouette = traceToolMesh(tool);
            silhouette.userData.milling = !tool.insert;
            group.add(silhouette);
            applyToolPose(currentPosition);
        }
        view.draw();
    }
    function highlightLine(lineNumber: number): boolean {
        if (!lines.length || activeLine === lineNumber) return false;
        const old = activeLine;
        activeLine = lineNumber;
        for (const key of [old, activeLine]) {
            if (key === undefined) continue;
            const indices = byLine.get(key);
            if (typeof indices === 'number') paint(indices, true);
            else indices?.forEach((i) => paint(i, true));
        }
        for (const line of paths) if (line) line.geometry.attributes.color.needsUpdate = true;
        return true;
    }
    function seekTo(index: number): number | undefined {
        const activeMarker = marker;
        if (!activeMarker) return;
        const offset = Math.max(0, Math.min(motionCount, index)) * 2;
        rapidLine?.geometry.setDrawRange(0, progress[offset]);
        cuttingLine?.geometry.setDrawRange(0, progress[offset + 1]);
        const isRapid = offset ? progress[offset] > progress[offset - 2] : progress[2] > 0;
        const line = isRapid ? rapidLine : cuttingLine;
        if (!line) throw new Error('Missing CAM trace line');
        point.fromBufferAttribute(
            line.geometry.attributes.position,
            offset ? progress[offset + Number(!isRapid)] - 1 : 0,
        );
        activeMarker.position.copy(point);
        activeMarker.visible = true;
        currentPosition = index;
        applyToolPose(index);
        view.draw();
        return lines[Math.max(0, offset / 2 - 1)];
    }
    function lineEnd(lineNumber: number): number | undefined {
        const indices = byLine.get(lineNumber);
        if (indices === undefined) return;
        if (typeof indices === 'number') return indices + 1;
        return indices[indices.length - 1] + 1;
    }
    function locate(event: { clientX: number; clientY: number }): number | undefined {
        if (!lines.length) return;
        const { camera, canvas } = view;
        const rect = canvas.getBoundingClientRect();
        const ray = new THREE.Raycaster();
        ray.params.Line.threshold = (5 * (camera.top - camera.bottom)) / (camera.zoom * rect.height);
        ray.setFromCamera(
            new THREE.Vector2(
                (2 * (event.clientX - rect.left)) / rect.width - 1,
                1 - (2 * (event.clientY - rect.top)) / rect.height,
            ),
            camera,
        );
        const visiblePaths: THREE.LineSegments[] = [];
        for (const line of paths) if (line?.visible) visiblePaths.push(line);
        const hit = ray.intersectObjects(visiblePaths, false)[0];
        if (!hit) return;
        const hitIndex = hit.index ?? NaN;
        const channel = paths.findIndex((line) => line === hit.object);
        if (channel < 0) return;
        let low = 0,
            high = motionCount;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (progress[mid * 2 + 2 + channel] <= hitIndex) low = mid + 1;
            else high = mid;
        }
        return lines[low];
    }
    return {
        ...view,
        motionCount,
        setTool,
        range(start: number, end: number) {
            for (const [channel, line] of paths.entries()) {
                const first = progress[start * 2 + channel] ?? 0;
                const last = progress[end * 2 + channel] ?? first;
                line?.geometry.setDrawRange(first, Math.max(0, last - first));
            }
            if (marker) marker.visible = false;
            if (silhouette) silhouette.visible = false;
            view.draw();
        },
        dashed(enabled: boolean) {
            if (!rapidLine) return;
            const old = rapidLine.material;
            if (enabled) {
                if (!rapidLine.geometry.hasAttribute('lineDistance')) rapidLine.computeLineDistances();
                const unit = bounds.getSize(new THREE.Vector3()).length() / 100;
                rapidLine.material = new THREE.LineDashedMaterial({
                    vertexColors: old.vertexColors,
                    color: old.color,
                    dashSize: unit,
                    gapSize: unit * 0.5,
                });
            } else
                rapidLine.material = new THREE.LineBasicMaterial({ vertexColors: old.vertexColors, color: old.color });
            old.dispose();
            view.draw();
        },
        style(feed: string, rapidColor: string, diagnostics: boolean) {
            if (!lines.length) return;
            base[0]?.set(rapidColor);
            base[1]?.set(feed);
            showWarnings = diagnostics;
            repaint();
            view.draw();
        },
        focusLine(lineNumber: number) {
            if (!lines.length) return;
            const changed = highlightLine(lineNumber);
            const end = lineEnd(lineNumber);
            if (end !== undefined) seekTo(end);
            else if (changed) view.draw();
            return end;
        },
        pick: locate,
        seek: seekTo,
        showRapid(value: boolean) {
            if (rapidLine) {
                rapidLine.visible = value;
                view.draw();
            }
        },
    };
}
