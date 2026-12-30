import type { SceneModel, SceneState, SelectionModifiers } from '../types.js';
import type { Label, Status } from '../../types.js';
import { element } from '../../shared/core/dom.js';
import { planeRotations } from '../scene/primitive-planes.js';
import { createWorldAxes } from './world-axes.js';
import { createMeshPicking } from './mesh-picking.js';

const RAD = Math.PI / 180;
// MiniCAD app/ui/preview/renderer.py distinguishes bodies, planes and topology.
const selectionColor = 0x4cc9f0;
const topologyColor = 0xffa61a;

// Owns the Three.js scene, camera controls and native MiniCAD meshes.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {SceneModel} deps.model
 * @param {Status} deps.status
 * @param {(index: number, modifiers?: SelectionModifiers) => void} deps.select
 * @param {(body:string, point:import("../../types.js").Point3)=>void} deps.pickPivot
 * @param {(plane: string) => void} deps.selectPlane
 */
export function createThreeView({
    state,
    L,
    model,
    status,
    select,
    selectPlane,
    pickPivot,
}: {
    state: SceneState;
    L: Label;
    model: SceneModel;
    status: Status;
    select: (index: number, modifiers?: SelectionModifiers) => void;
    pickPivot: (body: string, point: import('../../types.js').Point3) => void;
    selectPlane: (plane: string) => void;
}) {
    const { bodyName, isBodyList, setSelection } = model;
    /** @type {WeakMap<import('three').Mesh, ReturnType<typeof createMeshPicking>>} */
    const meshPicking: WeakMap<import('three').Mesh, ReturnType<typeof createMeshPicking>> = new WeakMap();
    let cleanup = () => {};
    let stopped = false;
    window.addEventListener('pagehide', () => {
        stopped = true;
        cleanup();
    });

    function update3dNotice() {
        const target = element('three-status');
        if (!target) return;
        if (!state.threeUri) {
            target.textContent = L('3D preview is unavailable. Build the extension to enable it.');
        } else if (state.nativePreview) {
            target.textContent = L('Native MiniCAD result');
        } else if (state.actions.length > 0 || state.objects.some((body) => body?.source || body?.boolean)) {
            target.textContent = L('Native preview is unavailable or outdated.');
        } else {
            target.textContent = state.objects.length && !state.inspecting ? L('Approximate primitive preview') : '';
        }
        target.hidden = !target.textContent;
    }

    /**
     * @param {import("../types.js").ThreeObject} group
     */
    function disposeGroup(group: import('../types.js').ThreeObject) {
        for (const child of [...group.children]) {
            group.remove(child);
            child.traverse?.((item) => {
                // Meshes and helpers can own geometry and one or more materials.
                if (
                    'geometry' in item &&
                    item.geometry &&
                    typeof item.geometry === 'object' &&
                    'dispose' in item.geometry &&
                    typeof item.geometry.dispose === 'function'
                )
                    item.geometry.dispose();
                if ('material' in item) {
                    for (const material of Array.isArray(item.material) ? item.material : [item.material]) {
                        material?.dispose?.();
                    }
                }
            });
        }
    }

    /**
     * @param {import("../types.js").ThreeModule} THREE
     * @param {import("../types.js").SceneBody} object
     */
    function primitiveMesh(THREE: import('../types.js').ThreeModule, object: import('../types.js').SceneBody) {
        /** @type {import('../types.js').Geometry | undefined} */
        let geometry: import('../types.js').Geometry | undefined;
        let z = 0;
        /** @param {import('../types.js').Geometry} target */
        const align = (target: import('../types.js').Geometry) => {
            target.translate(0, 0, z);
            if (object.axis === 'X') target.rotateY(Math.PI / 2);
            else if (object.axis === 'Y') target.rotateX(-Math.PI / 2);
        };
        /** @param {'radius' | 'height' | 'top_radius' | 'sides' | 'major_radius' | 'minor_radius'} key */
        const value = (
            key: 'radius' | 'height' | 'top_radius' | 'sides' | 'major_radius' | 'minor_radius',
            fallback = 0,
        ) => (object[key] === undefined ? fallback : object[key]);
        if (
            ['radius', 'height', 'top_radius', 'sides', 'major_radius', 'minor_radius'].some(
                (key) => object[key] !== undefined && !Number.isFinite(object[key]),
            )
        )
            return;
        switch (object.primitive) {
            case 'box': {
                const size = object.size === undefined ? [70, 50, 10] : object.size;
                if (
                    !Array.isArray(size) ||
                    size.length !== 3 ||
                    !size.every(Number.isFinite) ||
                    size[0] <= 0 ||
                    size[1] <= 0 ||
                    size[2] === 0
                )
                    return;
                geometry = new THREE.BoxGeometry(size[0], size[1], Math.abs(size[2]));
                z = size[2] / 2;
                geometry.translate(Math.abs(size[0]) / 2, Math.abs(size[1]) / 2, z);
                break;
            }
            case 'cylinder': {
                const radius = value('radius', 20);
                const height = value('height', 40);
                if (radius <= 0 || height === 0) return;
                geometry = new THREE.CylinderGeometry(radius, radius, Math.abs(height), 32);
                geometry.rotateX(Math.PI / 2);
                z = height / 2;
                break;
            }
            case 'sphere':
                if (value('radius', 20) <= 0) return;
                geometry = new THREE.SphereGeometry(value('radius', 20), 32, 16);
                break;
            case 'cone':
            case 'pyramid': {
                const radius = value('radius', 20);
                const top = value('top_radius', 0);
                const height = value('height', 40);
                const sides = object.primitive === 'pyramid' ? value('sides', 4) : 32;
                if (radius <= 0 || top < 0 || height === 0 || !Number.isInteger(sides) || sides < 3 || sides > 4096)
                    return;
                geometry = new THREE.CylinderGeometry(top, Math.max(0, radius), Math.abs(height), sides);
                geometry.rotateX(height < 0 ? -Math.PI / 2 : Math.PI / 2);
                z = height / 2;
                break;
            }
            case 'torus':
                if (value('major_radius', 25) <= 0 || value('minor_radius', 5) <= 0) return;
                geometry = new THREE.TorusGeometry(value('major_radius', 25), value('minor_radius', 5), 16, 48);
                break;
            case 'prism': {
                const height = value('height', 40);
                if (
                    height === 0 ||
                    value('radius', 20) <= 0 ||
                    !Number.isInteger(value('sides', 6)) ||
                    value('sides', 6) < 3 ||
                    value('sides', 6) > 4096
                )
                    return;
                geometry = new THREE.CylinderGeometry(
                    value('radius', 20),
                    value('radius', 20),
                    Math.abs(height),
                    value('sides', 6),
                );
                geometry.rotateX(Math.PI / 2);
                z = height / 2;
                break;
            }
            default:
                return undefined;
        }
        if (!geometry) return undefined;
        if (object.primitive !== 'box' && object.primitive !== 'sphere') align(geometry);
        const material = new THREE.MeshStandardMaterial({
            color: 0xaebfd1,
            metalness: 0.15,
            roughness: 0.62,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = bodyName(object);
        return mesh;
    }

    /**
     * @param {import("../types.js").ThreeModule} THREE
     * @param {import("../types.js").ThreeObject} target
     * @param {import("../types.js").SolidTransform} [transform]
     */
    function applyTransform3d(
        THREE: import('../types.js').ThreeModule,
        target: import('../types.js').ThreeObject,
        transform?: import('../types.js').SolidTransform,
    ) {
        if (!transform || typeof transform !== 'object') return;
        if (Array.isArray(transform.translate) && transform.translate.length === 3) {
            target.position.x += Number(transform.translate[0]) || 0;
            target.position.y += Number(transform.translate[1]) || 0;
            target.position.z += Number(transform.translate[2]) || 0;
        }
        if (Array.isArray(transform.rotate)) {
            for (const entry of transform.rotate) {
                if (!Array.isArray(entry) || entry.length < 2) continue;
                const axis = String(entry[0]).toUpperCase();
                const radians = (Number(entry[1]) || 0) * RAD;
                const vector =
                    axis === 'X'
                        ? new THREE.Vector3(1, 0, 0)
                        : axis === 'Y'
                          ? new THREE.Vector3(0, 1, 0)
                          : axis === 'Z'
                            ? new THREE.Vector3(0, 0, 1)
                            : undefined;
                if (vector) target.rotateOnWorldAxis(vector, radians);
            }
        }
        if (transform.mirror && ['X', 'Y', 'Z'].includes(String(transform.mirror).toUpperCase())) {
            const axis = String(transform.mirror).toLowerCase();
            if (axis === 'x') target.scale.x *= -1;
            else if (axis === 'y') target.scale.y *= -1;
            else target.scale.z *= -1;
        }
        const scale = Number(transform.scale);
        if (Number.isFinite(scale) && scale > 0) target.scale.multiplyScalar(scale);
    }

    /**
     * @param {import("../types.js").SceneView3D} view
     */
    function set3dFrustum(view: import('../types.js').SceneView3D) {
        const { camera, renderer, halfSpan } = view;
        const { clientWidth, clientHeight } = renderer.domElement;
        const aspect = Math.max(1, clientWidth) / Math.max(1, clientHeight);
        camera.top = halfSpan / Math.min(1, aspect);
        camera.bottom = -camera.top;
        camera.right = camera.top * aspect;
        camera.left = -camera.right;
        camera.updateProjectionMatrix();
        view.invalidate?.();
    }

    function fit3d() {
        const view = state.view3d;
        if (!view) return;
        const { THREE, camera, controls, group } = view;
        const box = new THREE.Box3().setFromObject(group);
        if (box.isEmpty()) {
            camera.position.set(220, -260, 180);
            controls.target.set(0, 0, 0);
            view.halfSpan = 150;
            camera.zoom = 1;
            set3dFrustum(view);
            controls.update();
            return;
        }
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const extent = Math.max(size.length(), 1);
        const distance = extent;
        camera.position.set(center.x + distance * 1.3, center.y - distance * 1.5, center.z + distance * 1.1);
        camera.near = Math.max(0.01, extent / 1000);
        camera.far = Math.max(1000, extent * 100);
        view.halfSpan = extent * 0.62;
        camera.zoom = 1;
        set3dFrustum(view);
        controls.target.copy(center);
        controls.update();
    }

    /** @param {import('../types.js').SceneCamera} camera */
    function restoreCamera(camera: import('../types.js').SceneCamera) {
        const view = state.view3d;
        if (!view) return;
        /** @param {unknown} point */
        const finitePoint = (point: unknown) =>
            Array.isArray(point) &&
            point.length === 3 &&
            point.every((value) => typeof value === 'number' && Number.isFinite(value));
        if (
            !finitePoint(camera.position) ||
            !finitePoint(camera.target) ||
            !Number.isFinite(camera.zoom) ||
            camera.zoom <= 0 ||
            !Number.isFinite(camera.halfSpan) ||
            camera.halfSpan <= 0
        )
            return;
        view.camera.position.set(camera.position[0], camera.position[1], camera.position[2]);
        view.controls.target.set(camera.target[0], camera.target[1], camera.target[2]);
        view.camera.zoom = camera.zoom;
        view.halfSpan = camera.halfSpan;
        set3dFrustum(view);
        view.controls.update();
        view.invalidate?.();
    }

    function sync3d(forceFit = false) {
        const view = state.view3d;
        if (!view) return;
        const { THREE, group, planes } = view;
        planes.visible = state.operation === 'primitives' && state.showPrimitivePlanes;
        for (const plane of planes.children) {
            if (!(plane instanceof THREE.Mesh) || !(plane.material instanceof THREE.MeshBasicMaterial)) continue;
            const selected = plane.name === state.primitivePlane;
            plane.material.color.setHex(0x3b82f6);
            plane.material.opacity = selected ? 65 / 255 : 22 / 255;
        }
        const revision = state.inspecting
            ? null
            : JSON.stringify({
                  objects: state.objects,
                  actions: state.actions,
              });
        const rebuild = view.geometryRevision !== revision || view.geometryPreview !== state.nativePreview;
        if (rebuild) {
            // Regions are tied to a specific tessellation, not just a body name.
            const tool = state.canvasPick;
            if (tool && 'regions' in tool && tool.regions.length) tool.reset();
            view.geometryRevision = revision;
            view.geometryPreview = state.nativePreview;
            disposeGroup(group);
            if (state.nativePreview) {
                const loader = new THREE.STLLoader();
                for (const [index, encoded] of (state.nativePreview.meshes ?? []).entries()) {
                    const bytes = Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));
                    const geometry = loader.parse(bytes.buffer);
                    const mesh = new THREE.Mesh(
                        geometry,
                        new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.15 }),
                    );
                    mesh.name = state.nativePreview.meshNames?.[index] ?? '';
                    group.add(mesh);
                }
            }
            if (!state.inspecting) {
                const hidden = new Set(
                    state.objects.filter((body) => body?.visible === false).map((body) => body.name),
                );
                const consumed = new Set();
                for (const action of state.actions) {
                    if (action?.op === 'boolean') consumed.add(action.tool);
                    else if (action?.op === 'delete') consumed.add(action.object);
                    else if (action?.op === 'visible') {
                        if (action.value) hidden.delete(action.object);
                        else hidden.add(action.object);
                    }
                }
                for (const object of state.objects.slice(state.nativePreview?.scene?.objects.length ?? 0)) {
                    const name = bodyName(object);
                    if (!object?.primitive || consumed.has(name) || hidden.has(name)) continue;
                    const mesh = primitiveMesh(THREE, object);
                    if (!mesh) continue;
                    applyTransform3d(THREE, mesh, object.transform);
                    group.add(mesh);
                }
            }
        }
        syncPicking();
        if (group.children.length && (forceFit || view.lastCount !== state.objects.length)) fit3d();
        view.lastCount = state.objects.length;
        update3dNotice();
    }

    function syncPicking() {
        const view = state.view3d;
        if (!view) return;
        const { THREE, group, selectedFaces, selectedEdges } = view;
        const tool = state.canvasPick;
        const topology = tool && 'regions' in tool;
        const picked = state.booleanEdit
            ? new Set([state.booleanEdit.base])
            : new Set(topology ? [] : model.selectedIndices().map(model.itemTarget));
        for (const mesh of group.children) {
            if (!(mesh instanceof THREE.Mesh) || !(mesh.material instanceof THREE.MeshStandardMaterial)) continue;
            const color =
                mesh.name && mesh.name === state.booleanEdit?.tool
                    ? 0xa8cde8
                    : mesh.name && picked.has(mesh.name)
                      ? selectionColor
                      : 0xaebfd1;
            mesh.material.color.setHex(color);
        }
        if (!topology) {
            selectedFaces.visible = selectedEdges.visible = false;
            view.invalidate?.();
            return;
        }
        const target = group.children.some((child) => child.name === tool.object);
        selectedFaces.visible = target && tool.faces.length > 0;
        selectedEdges.visible = target && tool.edges.length > 0;
        if (target && view.displayedRegions !== tool.regions) {
            view.displayedRegions = tool.regions;
            if (selectedFaces.visible) {
                selectedFaces.geometry.dispose();
                selectedFaces.geometry = new THREE.BufferGeometry();
                selectedFaces.geometry.setAttribute('position', new THREE.BufferAttribute(mergeRegions(tool.faces), 3));
            }
            if (selectedEdges.visible) {
                selectedEdges.geometry.dispose();
                selectedEdges.geometry = new THREE.LineSegmentsGeometry().setPositions(mergeRegions(tool.edges));
            }
        }
        view.invalidate?.();
    }

    /** @param {import('../types.js').ThreeModule} THREE @param {import('three').Mesh} mesh */
    function pickingFor(THREE: import('../types.js').ThreeModule, mesh: import('three').Mesh) {
        let picking = meshPicking.get(mesh);
        if (!picking) {
            picking = createMeshPicking(THREE, mesh);
            meshPicking.set(mesh, picking);
        }
        return picking;
    }

    /**
     * @param {import('../types.js').SceneView3D} view
     * @param {import('three').Ray} ray
     * @param {number} tolerance
     * @param {number} surfaceDepth
     */
    function pickEdge(
        { THREE, group }: import('../types.js').SceneView3D,
        ray: import('three').Ray,
        tolerance: number,
        surfaceDepth: number,
    ) {
        const bounds = new THREE.Box3();
        const start = new THREE.Vector3();
        const end = new THREE.Vector3();
        const onRay = new THREE.Vector3();
        let nearest = tolerance ** 2;
        let depth = surfaceDepth + tolerance;
        let edge;
        for (const mesh of group.children) {
            if (!(mesh instanceof THREE.Mesh) || !mesh.name) continue;
            if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
            bounds.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld).expandByScalar(tolerance);
            if (!ray.intersectsBox(bounds)) continue;
            const picking = pickingFor(THREE, mesh);
            for (let i = 0; i < picking.segments.length; i += 6) {
                start.fromArray(picking.segments, i);
                end.fromArray(picking.segments, i + 3);
                const distance = ray.distanceSqToSegment(start, end, onRay);
                if (distance > nearest) continue;
                const candidateDepth = onRay.distanceTo(ray.origin);
                if (candidateDepth > surfaceDepth + tolerance || (distance === nearest && candidateDepth >= depth))
                    continue;
                nearest = distance;
                depth = candidateDepth;
                // Resolve along the segment interior so a click near a vertex is not ambiguous in MiniCAD.
                edge = {
                    object: mesh.name,
                    point: start.add(end).multiplyScalar(0.5).toArray(),
                    picking,
                    index: i / 6,
                };
            }
        }
        return edge;
    }

    async function setup3d() {
        if (state.view3d || state.threeLoading) return;
        if (!state.threeUri) {
            update3dNotice();
            return;
        }
        state.threeLoading = true;
        try {
            /** @type {import("../types.js").ThreeModule} */
            const THREE: import('../types.js').ThreeModule = await import(state.threeUri);
            if (stopped) return;
            const canvas = element('three-canvas');
            const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.setClearColor(0x000000, 0);
            cleanup = () => renderer.dispose();
            const scene = new THREE.Scene();
            const camera = new THREE.OrthographicCamera(-150, 150, 150, -150, 0.1, 100000);
            camera.up.set(0, 0, 1);
            const controls = new THREE.OrbitControls(camera, canvas);
            cleanup = () => {
                controls.dispose();
                disposeGroup(scene);
                renderer.dispose();
            };
            controls.enableDamping = true;
            controls.dampingFactor = 0.08;
            controls.minZoom = 0.05;
            controls.maxZoom = 150;
            camera.position.set(220, -260, 180);
            controls.target.set(0, 0, 0);
            controls.update();
            scene.add(new THREE.AmbientLight(0xffffff, 1.1));
            const key = new THREE.DirectionalLight(0xffffff, 2.2);
            key.position.set(80, -120, 180);
            scene.add(key);
            const fill = new THREE.DirectionalLight(0xaac4e0, 0.8);
            fill.position.set(-120, 80, 60);
            scene.add(fill);
            const grid = new THREE.GridHelper(600, 30, 0x737373, 0x303030);
            grid.rotation.x = Math.PI / 2;
            scene.add(grid);
            const group = new THREE.Group();
            scene.add(group);
            const axes = createWorldAxes(THREE, element('viewport3d'));
            scene.add(axes.group);
            cleanup = () => {
                axes.dispose();
                controls.dispose();
                disposeGroup(scene);
                renderer.dispose();
            };
            const planes = new THREE.Group();
            planes.visible = false;
            for (const [name, rotate] of Object.entries(planeRotations)) {
                const geometry = new THREE.PlaneGeometry(90, 90);
                const plane = new THREE.Mesh(
                    geometry,
                    new THREE.MeshBasicMaterial({
                        color: 0xaebfd1,
                        side: THREE.DoubleSide,
                        transparent: true,
                        depthWrite: false,
                    }),
                );
                plane.name = name;
                plane.add(
                    new THREE.LineSegments(
                        new THREE.EdgesGeometry(geometry),
                        new THREE.LineBasicMaterial({ color: 0xaebfd1 }),
                    ),
                );
                applyTransform3d(THREE, plane, { rotate });
                planes.add(plane);
            }
            scene.add(planes);
            const highlightOffset = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 };
            const selectedFaces = new THREE.Mesh(
                new THREE.BufferGeometry(),
                new THREE.MeshBasicMaterial({
                    ...highlightOffset,
                    color: topologyColor,
                    opacity: 0.8,
                    transparent: true,
                    depthWrite: false,
                    side: THREE.DoubleSide,
                }),
            );
            const selectedEdges = new THREE.LineSegments2(
                new THREE.LineSegmentsGeometry(),
                new THREE.LineMaterial({ ...highlightOffset, color: topologyColor, linewidth: 3 }),
            );
            selectedFaces.visible = selectedEdges.visible = false;
            selectedEdges.renderOrder = 2;
            scene.add(selectedFaces, selectedEdges);
            /** @type {import("../types.js").SceneView3D} */
            const view: import('../types.js').SceneView3D = {
                THREE,
                renderer,
                scene,
                camera,
                controls,
                group,
                planes,
                selectedFaces,
                selectedEdges,
                halfSpan: 150,
                lastCount: -1,
                cube: null,
            };
            state.view3d = view;
            const listeners = new AbortController();
            const listenerOptions = { signal: listeners.signal };
            /**
             * @type {number[] | undefined}
             */
            let pressed: number[] | undefined;
            const ray = new THREE.Raycaster();
            canvas.addEventListener(
                'pointerdown',
                (event) => {
                    if (event.button === 0) pressed = [event.pointerId, event.clientX, event.clientY];
                },
                listenerOptions,
            );
            canvas.addEventListener(
                'pointermove',
                (event) => {
                    if (
                        pressed?.[0] === event.pointerId &&
                        Math.hypot(event.clientX - pressed[1], event.clientY - pressed[2]) > 4
                    )
                        pressed = undefined;
                },
                listenerOptions,
            );
            canvas.addEventListener(
                'pointercancel',
                () => {
                    pressed = undefined;
                },
                listenerOptions,
            );
            canvas.addEventListener(
                'pointerup',
                (event) => {
                    const start = pressed;
                    pressed = undefined;
                    if (
                        !start ||
                        event.button !== 0 ||
                        event.pointerId !== start[0] ||
                        Math.hypot(event.clientX - start[1], event.clientY - start[2]) > 4
                    )
                        return;
                    const rect = canvas.getBoundingClientRect();
                    camera.updateMatrixWorld();
                    group.updateMatrixWorld();
                    ray.setFromCamera(
                        new THREE.Vector2(
                            ((event.clientX - rect.left) / rect.width) * 2 - 1,
                            1 - ((event.clientY - rect.top) / rect.height) * 2,
                        ),
                        camera,
                    );
                    const surface = ray.intersectObjects(group.children, false)[0];
                    const hit = surface?.object;
                    if (event.shiftKey && !state.inspecting && hit?.name && surface) {
                        if (!state.nativePreviewRequest && !state.applyRequest && !state.fileRequest)
                            pickPivot(hit.name, surface.point.toArray());
                        return;
                    }
                    const tool = state.canvasPick;
                    if (tool && 'regions' in tool) {
                        if (tool.kind === 'edge') {
                            const tolerance =
                                ((camera.top - camera.bottom) / camera.zoom / Math.max(rect.height, 1)) * 7;
                            const edge = pickEdge(view, ray.ray, tolerance, surface?.distance ?? Infinity);
                            if (edge) tool.pick(edge.object, edge.point, edge.picking.edge(edge.index));
                            else status(L('Click an edge on the canvas.'));
                        } else if (
                            surface &&
                            hit instanceof THREE.Mesh &&
                            hit.name &&
                            typeof surface.faceIndex === 'number' &&
                            Number.isInteger(surface.faceIndex)
                        ) {
                            const faceIndex = surface.faceIndex;
                            const picking = pickingFor(THREE, hit);
                            tool.pick(hit.name, picking.facePoint(faceIndex), picking.face(faceIndex));
                        }
                        return;
                    }
                    if (tool) {
                        if (
                            surface &&
                            (tool.kind === 'position' || (tool.kind === 'pivot' && hit.name === tool.object))
                        )
                            tool.pick(surface.point.toArray());
                        return;
                    }
                    if (!hit && planes.visible) {
                        const plane = ray.intersectObjects(planes.children, false)[0]?.object;
                        if (plane) {
                            selectPlane(plane.name);
                            return;
                        }
                    }
                    const index = hit?.name ? state.objects.findIndex((object) => bodyName(object) === hit.name) : -1;
                    if (index >= 0 || !state.inspecting) {
                        if (!isBodyList()) setSelection(-1);
                        state.sceneList = 'objects';
                        select(index, event);
                    }
                },
                listenerOptions,
            );
            /** @type {import('../types.js').ViewCube | null} */
            let cube: import('../types.js').ViewCube | null = null;
            const releaseScene = cleanup;
            cleanup = () => {
                listeners.abort();
                cube?.dispose?.();
                releaseScene();
                state.view3d = null;
            };
            if (state.cubeUri) {
                try {
                    /** @type {import("../types.js").ViewCubeModule} */
                    const module: import('../types.js').ViewCubeModule = await import(state.cubeUri);
                    if (stopped) return;
                    cube = module.viewCube(
                        element('viewport3d'),
                        (position) => {
                            module.orientCadView(controls, position);
                            view.invalidate?.();
                        },
                        (x, y) => {
                            controls.rotateLeft(x * 0.012);
                            controls.rotateUp(y * 0.012);
                            controls.update();
                            view.invalidate?.();
                        },
                    );
                    state.view3d.cube = cube;
                } catch {
                    cube = null;
                    state.view3d.cube = null;
                }
            }
            const resize = () => {
                const width = canvas.clientWidth || 1;
                const height = canvas.clientHeight || 1;
                renderer.setSize(width, height, false);
                set3dFrustum(view);
            };
            const observer = new ResizeObserver(resize);
            /**
             * @type {number | null}
             */
            let frame: number | null = null;
            const invalidate = () => {
                if (frame !== null || stopped || document.hidden) return;
                frame = requestAnimationFrame(() => {
                    frame = null;
                    if (stopped || document.hidden) return;
                    controls.update();
                    axes.update(camera, canvas.clientWidth, canvas.clientHeight);
                    renderer.render(scene, camera);
                    cube?.draw(camera);
                });
            };
            view.invalidate = invalidate;
            controls.addEventListener('change', invalidate);
            document.addEventListener('visibilitychange', invalidate, listenerOptions);
            const releaseView = cleanup;
            cleanup = () => {
                if (frame !== null) cancelAnimationFrame(frame);
                observer.disconnect();
                controls.removeEventListener('change', invalidate);
                releaseView();
            };
            observer.observe(canvas);
            resize();
            invalidate();
            sync3d(true);
        } catch (error) {
            cleanup();
            cleanup = () => {};
            state.view3d = null;
            status(`3D: ${error instanceof Error ? error.message : String(error)}`, 'error');
            update3dNotice();
        } finally {
            state.threeLoading = false;
        }
    }

    return { fit3d, restoreCamera, setup3d, sync3d, syncPicking, update3dNotice };
}

/** @param {Float32Array[]} regions */
function mergeRegions(regions: Float32Array[]) {
    const positions = new Float32Array(regions.reduce((sum, r) => sum + r.length, 0));
    let offset = 0;
    for (const region of regions) {
        positions.set(region, offset);
        offset += region.length;
    }
    return positions;
}
