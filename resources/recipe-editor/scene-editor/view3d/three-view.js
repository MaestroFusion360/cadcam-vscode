// @ts-check
/** @import { SceneModel, SceneState, SelectionModifiers } from '../types.js' */
/** @import { Label, Status } from '../../types.js' */
import { element } from '../../js/core/dom.js';
import { planeRotations } from '../scene/primitive-planes.js';
import { createWorldAxes } from './world-axes.js';

const RAD = Math.PI / 180;

// Owns the Three.js scene, camera controls and native MiniCAD meshes.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {SceneModel} deps.model
 * @param {Status} deps.status
 * @param {(index: number, modifiers?: SelectionModifiers) => void} deps.select
 * @param {(plane: string) => void} deps.selectPlane
 */
export function createThreeView({ state, L, model, status, select, selectPlane }) {
    const { bodyName, isBodyList, setSelection } = model;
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
    function disposeGroup(group) {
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
    function primitiveMesh(THREE, object) {
        let geometry;
        let z = 0;
        const align = () => {
            geometry.translate(0, 0, z);
            if (object.axis === 'X') geometry.rotateY(Math.PI / 2);
            else if (object.axis === 'Y') geometry.rotateX(-Math.PI / 2);
        };
        /** @param {'radius' | 'height' | 'top_radius' | 'sides' | 'major_radius' | 'minor_radius'} key */
        const value = (key, fallback = 0) => (object[key] === undefined ? fallback : object[key]);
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
        if (object.primitive !== 'box' && object.primitive !== 'sphere') align();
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
    function applyTransform3d(THREE, target, transform) {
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
            target.scale[axis] *= -1;
        }
        const scale = Number(transform.scale);
        if (Number.isFinite(scale) && scale > 0) target.scale.multiplyScalar(scale);
    }

    /**
     * @param {import("../types.js").SceneView3D} view
     */
    function set3dFrustum(view) {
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

    function sync3d(forceFit = false) {
        const view = state.view3d;
        if (!view) return;
        const { THREE, group, planes } = view;
        planes.visible = state.operation === 'primitives' && state.showPrimitivePlanes;
        for (const plane of planes.children) {
            if (!(plane instanceof THREE.Mesh) || !(plane.material instanceof THREE.MeshBasicMaterial)) continue;
            const selected = plane.name === state.primitivePlane;
            plane.material.color.setHex(selected ? 0xe8a33d : 0xaebfd1);
            plane.material.opacity = selected ? 0.34 : 0.14;
        }
        const revision = state.inspecting
            ? null
            : JSON.stringify({
                  objects: state.objects,
                  actions: state.actions,
              });
        const rebuild = view.geometryRevision !== revision || view.geometryPreview !== state.nativePreview;
        if (rebuild) {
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
        const items = model.currentList();
        const picked = state.booleanEdit
            ? new Set([state.booleanEdit.base])
            : new Set(
                  model
                      .selectedIndices()
                      .map((index) => (isBodyList() ? bodyName(items[index]) : items[index]?.object)),
              );
        for (const mesh of group.children) {
            if (!(mesh instanceof THREE.Mesh) || !(mesh.material instanceof THREE.MeshStandardMaterial)) continue;
            const color =
                mesh.name && mesh.name === state.booleanEdit?.tool
                    ? 0xa8cde8
                    : mesh.name && picked.has(mesh.name)
                      ? 0xe8a33d
                      : 0xaebfd1;
            mesh.material.color.setHex(color);
        }
        if (group.children.length && (forceFit || view.lastCount !== state.objects.length)) fit3d();
        view.lastCount = state.objects.length;
        view.invalidate?.();
        update3dNotice();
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
            const THREE = await import(state.threeUri);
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
            const grid = new THREE.GridHelper(600, 30, 0x4b5563, 0x343a40);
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
            /** @type {import("../types.js").SceneView3D} */
            const view = {
                THREE,
                renderer,
                scene,
                camera,
                controls,
                group,
                planes,
                halfSpan: 150,
                lastCount: -1,
                cube: null,
            };
            state.view3d = view;
            const listeners = new AbortController();
            const listenerOptions = { signal: listeners.signal };
            let pressed;
            const ray = new THREE.Raycaster();
            canvas.addEventListener(
                'pointerdown',
                (event) => {
                    if (event.button === 0) pressed = [event.pointerId, event.clientX, event.clientY];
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
                        event.pointerId !== start[0] ||
                        Math.hypot(event.clientX - start[1], event.clientY - start[2]) > 4
                    )
                        return;
                    const rect = canvas.getBoundingClientRect();
                    ray.setFromCamera(
                        new THREE.Vector2(
                            ((event.clientX - rect.left) / rect.width) * 2 - 1,
                            1 - ((event.clientY - rect.top) / rect.height) * 2,
                        ),
                        camera,
                    );
                    const hit = ray.intersectObjects(group.children, false)[0]?.object;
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
            let cube = null;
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
                    const module = await import(state.cubeUri);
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
            let frame = null;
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

    return { fit3d, setup3d, sync3d, update3dNotice };
}
