import * as THREE from './vendor/three/three.module.min.js';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import { raster } from './raster.js';
import { viewCube } from './view-cube.js';

const directions = {
    iso: [1, -1, 1],
    xy: [0, 0, 1],
    '-xy': [0, 0, -1],
    xz: [0, -1, 0],
    '-xz': [0, 1, 0],
    yz: [1, 0, 0],
    '-yz': [-1, 0, 0],
};
// Match MiniCAD's STL crease threshold and let Three.js remove coplanar diagonals.
const featureAngle = THREE.MathUtils.radToDeg(Math.acos(0.995));

function color(name, fallback) {
    return getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;
}

export function modelViewer(viewport, model, initialView, onOrientation, fixedPlanes = false) {
    const bounds = new THREE.Box3().setFromObject(model);
    if (bounds.isEmpty()) throw new Error(document.body.dataset.stepError);
    const center = bounds.getCenter(new THREE.Vector3());
    const extent = bounds.getSize(new THREE.Vector3());
    const radius = Math.max(bounds.getBoundingSphere(new THREE.Sphere()).radius, 0.001);
    model.position.sub(center);
    const scene = new THREE.Scene();
    scene.add(model, new THREE.HemisphereLight(0xffffff, 0x64748b, 2));
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.className = 'geometry';
    viewport.replaceChildren(renderer.domElement);

    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, radius * 0.001, radius * 100);
    const light = new THREE.DirectionalLight(0xffffff, 2.4);
    light.position.set(1, 2, 4);
    camera.add(light);
    scene.add(camera);
    const cube = fixedPlanes ? null : viewCube(viewport, setOrientation);
    const draw = () => {
        renderer.render(scene, camera);
        cube?.draw(camera);
    };
    let orientation = initialView;
    const resize = () => {
        const width = Math.max(viewport.clientWidth, 1);
        const height = Math.max(viewport.clientHeight, 1);
        const aspect = width / height;
        const half = fixedPlanes
            ? 0.56 * Math.max(extent[orientation[0]] / aspect, extent[orientation[1]], radius * 0.02)
            : (radius * 1.12) / Math.min(aspect, 1);
        camera.left = -half * aspect;
        camera.right = half * aspect;
        camera.top = half;
        camera.bottom = -half;
        camera.updateProjectionMatrix();
        renderer.setSize(width, height, false);
        draw();
    };
    let active;
    function setOrientation(value) {
        orientation = value;
        // OrbitControls caches the camera's up vector.
        active?.dispose();
        const xy = value === 'xy' || value === '-xy';
        camera.up.set(0, xy ? 1 : 0, xy ? 0 : 1);
        camera.position
            .fromArray(directions[value] || directions.iso)
            .normalize()
            .multiplyScalar(radius * 3);
        camera.zoom = 1;
        camera.lookAt(0, 0, 0);
        active = new OrbitControls(camera, renderer.domElement);
        if (fixedPlanes) {
            active.enableRotate = false;
            active.mouseButtons.LEFT = THREE.MOUSE.PAN;
            active.touches.ONE = THREE.TOUCH.PAN;
        }
        active.minZoom = 0.05;
        active.maxZoom = 150;
        active.addEventListener('change', draw);
        resize();
        onOrientation?.(value);
    }
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    setOrientation(initialView);
    let wireframe;
    let wireMaterial;
    return {
        draw,
        setOrientation,
        setWireframe(enabled) {
            if (enabled && !model.userData.edges && !wireframe) {
                wireframe = new THREE.Group();
                wireMaterial = new THREE.LineBasicMaterial({ color: color('--vscode-charts-blue', '#59bce3') });
                model.updateWorldMatrix(true, true);
                model.traverse((object) => {
                    if (!object.isMesh) return;
                    const geometry = new THREE.EdgesGeometry(object.geometry, featureAngle);
                    const lines = new THREE.LineSegments(geometry, wireMaterial);
                    lines.applyMatrix4(object.matrixWorld);
                    wireframe.add(lines);
                });
                scene.add(wireframe);
            }
            if (model.userData.edges) {
                model.traverse((object) => {
                    if (object.isMesh) object.visible = !enabled;
                });
                model.userData.edges.visible = true;
            } else {
                model.visible = !enabled;
            }
            if (wireframe) wireframe.visible = enabled;
            draw();
        },
        fit() {
            const direction = camera.position.clone().sub(active.target).normalize();
            active.target.set(0, 0, 0);
            camera.position.copy(direction.multiplyScalar(radius * 3));
            camera.zoom = 1;
            camera.updateProjectionMatrix();
            active.update();
            draw();
        },
        zoom(factor) {
            camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, active.minZoom, active.maxZoom);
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
        dispose() {
            observer.disconnect();
            active.dispose();
            cube?.dispose();
            model.traverse(({ geometry, material }) => {
                geometry?.dispose();
                material?.dispose();
            });
            wireframe?.children.forEach(({ geometry }) => geometry.dispose());
            wireMaterial?.dispose();
            renderer.dispose();
            renderer.forceContextLoss();
            renderer.domElement.remove();
        },
    };
}

let occtModule;
function loadOcct() {
    return (occtModule ??= new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = new URL('./vendor/occt/occt-import-js.js', import.meta.url).href;
        script.onload = async () => {
            try {
                resolve(
                    await globalThis.occtimportjs({
                        locateFile: (name) => new URL(`./vendor/occt/${name}`, import.meta.url).href,
                    }),
                );
            } catch (error) {
                reject(new Error(document.body.dataset.stepError, { cause: error }));
            }
        };
        script.onerror = () => reject(new Error(document.body.dataset.stepError));
        document.head.append(script);
    }).catch((error) => {
        occtModule = undefined;
        throw error;
    }));
}

export async function stepModel(data, signal) {
    const occt = await loadOcct();
    signal.throwIfAborted();
    const result = occt.ReadStepFile(new Uint8Array(data), null);
    if (!result.success || !result.meshes?.length) throw new Error(document.body.dataset.stepError);
    const group = new THREE.Group();
    const edges = new THREE.Group();
    group.userData.edges = edges;
    for (const mesh of result.meshes) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.attributes.position.array, 3));
        geometry.setIndex(mesh.index.array);
        if (mesh.attributes.normal) {
            geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.attributes.normal.array, 3));
        } else {
            geometry.computeVertexNormals();
        }
        const material = new THREE.MeshStandardMaterial({
            color: new THREE.Color(...(mesh.color || [0.65, 0.72, 0.82])),
            metalness: 0.05,
            roughness: 0.65,
            side: THREE.DoubleSide,
        });
        group.add(new THREE.Mesh(geometry, material));
        const edgeMaterial = new THREE.LineBasicMaterial({
            color: 0x49576d,
            transparent: true,
            opacity: 0.55,
        });
        edges.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 35), edgeMaterial));
    }
    group.add(edges);
    return group;
}

export async function stlModel(data, signal) {
    const { STLLoader } = await import('./vendor/three/STLLoader.js');
    signal.throwIfAborted();
    try {
        const geometry = new STLLoader().parse(data);
        geometry.computeBoundingBox();
        const { min, max } = geometry.boundingBox;
        if (geometry.boundingBox.isEmpty() || ![...min, ...max].every(Number.isFinite)) {
            geometry.dispose();
            throw new Error('Empty or invalid STL bounds');
        }
        const colored = geometry.hasAttribute('color');
        const material = new THREE.MeshStandardMaterial({
            color: colored ? 0xffffff : new THREE.Color(0.65, 0.72, 0.82),
            vertexColors: colored,
            opacity: colored ? geometry.alpha : 1,
            transparent: colored && geometry.alpha < 1,
            metalness: 0.05,
            roughness: 0.65,
            side: THREE.DoubleSide,
        });
        return new THREE.Mesh(geometry, material);
    } catch (error) {
        throw new Error(document.body.dataset.stlError, { cause: error });
    }
}

function traceLine(points, origin, colorValue) {
    const geometry = new THREE.BufferGeometry();
    const positions = Float32Array.from(points, (value, index) => value - origin[index % 3]);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: colorValue }));
}

export function traceViewer(viewport, trace, initialView, showRapid, onOrientation, fixedPlanes = false) {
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
    let marker;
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
    const view = modelViewer(viewport, group, initialView, onOrientation, fixedPlanes);
    return {
        ...view,
        motionCount,
        seek(index) {
            if (!marker) return;
            const offset = Math.max(0, Math.min(motionCount, index)) * 2;
            rapidLine?.geometry.setDrawRange(0, progress[offset]);
            cuttingLine?.geometry.setDrawRange(0, progress[offset + 1]);
            const isRapid = offset ? progress[offset] > progress[offset - 2] : progress[2] > 0;
            const line = isRapid ? rapidLine : cuttingLine;
            point.fromBufferAttribute(
                line.geometry.attributes.position,
                offset ? progress[offset + Number(!isRapid)] - 1 : 0,
            );
            marker.position.copy(point);
            marker.visible = true;
            view.draw();
        },
        showRapid(value) {
            if (rapidLine) {
                rapidLine.visible = value;
                view.draw();
            }
        },
    };
}
