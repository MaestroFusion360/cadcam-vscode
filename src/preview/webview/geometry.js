import * as THREE from './three-view.js';
import { raster } from './raster.js';
import { orientCadView, viewCube } from './view-cube.js';
import { readPreviewResource, runPreviewTask } from './worker-task.js';

const directions = {
    iso: [1, -1, 1],
    xy: [0, 0, 1],
    xz: [0, -1, 0],
    yz: [1, 0, 0],
};

function color(name, fallback) {
    return getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;
}

function disposeObjects(root) {
    const materials = new Set();
    root.traverse(({ geometry, material }) => {
        geometry?.dispose();
        for (const item of Array.isArray(material) ? material : [material]) {
            if (item) materials.add(item);
        }
    });
    for (const material of materials) material.dispose();
}

// A webview displays one document. Keep its GPU context across Refresh and release it on unload.
let documentRenderer;

function releaseRenderer() {
    documentRenderer?.dispose();
    documentRenderer?.forceContextLoss();
    documentRenderer?.domElement.remove();
    documentRenderer = undefined;
}

function rendererForDocument() {
    if (!documentRenderer) {
        documentRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        documentRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        documentRenderer.domElement.className = 'geometry';
        window.addEventListener('pagehide', releaseRenderer, { once: true });
    }
    return documentRenderer;
}

function modelViewer(viewport, model, initialView, fixedPlanes = false, cameraState) {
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

    let renderer;
    let controls;
    let cube;
    let observer;
    let frame;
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
    function orient() {
        orientCadView(controls, direction, { center: new THREE.Vector3(), distance: radius * 3, zoom: 1 });
        if (fixedPlanes) {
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
    function setOrientation(value) {
        direction.fromArray(directions[value]);
        orient();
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
        if (fixedPlanes) {
            // Match the MLightCAD drawing viewport's wheel and pinch zoom.
            controls.zoomSpeed = 5;
            controls.zoomToCursor = true;
            controls.enableRotate = false;
            controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
            controls.touches.ONE = THREE.TOUCH.PAN;
            controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
        } else {
            cube = viewCube(
                viewport,
                ({ x, y, z }) => {
                    direction.set(x, y, z);
                    orient();
                },
                (x, y) => {
                    controls.rotateLeft(x * 0.012);
                    controls.rotateUp(y * 0.012);
                },
            );
        }
        controls.addEventListener('change', draw);
        setOrientation(initialView);
        if (cameraState?.initial) {
            const view = cameraState.initial;
            camera.position.fromArray(view.position);
            controls.target.fromArray(view.target);
            camera.zoom = view.zoom;
            halfWidth = view.halfWidth;
            halfHeight = view.halfHeight;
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
        camera,
        canvas: renderer.domElement,
        setOrientation,
        fit() {
            direction.copy(camera.position).sub(controls.target).normalize();
            orient();
        },
        zoom(factor) {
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

export async function solidViewer(viewport, format, data, signal, cameraState) {
    let meshes;
    try {
        const wasm =
            format === 'step'
                ? await readPreviewResource(new URL('./vendor/occt/occt-import-js.wasm', import.meta.url), signal)
                : undefined;
        meshes = await runPreviewTask(format, { data, wasm }, wasm ? [data, wasm] : [data], signal);
    } catch (error) {
        signal.throwIfAborted();
        throw new Error(document.body.dataset[format === 'step' ? 'stepError' : 'stlError'], { cause: error });
    }
    signal.throwIfAborted();
    const model = new THREE.Group();
    const surfaces = new THREE.Group();
    model.add(surfaces);
    const materials = new Map();
    function material(rgb, vertexColors, opacity = 1) {
        const key = JSON.stringify([rgb, vertexColors, opacity]);
        if (!materials.has(key)) {
            materials.set(
                key,
                new THREE.MeshStandardMaterial({
                    color: vertexColors ? 0xffffff : new THREE.Color(...(rgb ?? [0.65, 0.72, 0.82])),
                    vertexColors,
                    opacity,
                    transparent: opacity < 1,
                    roughness: 0.65,
                    side: THREE.DoubleSide,
                }),
            );
        }
        return materials.get(key);
    }
    for (const { position, normal, index, color, opacity, groups, bounds } of meshes) {
        const geometry = new THREE.BufferGeometry();
        geometry.boundingBox = new THREE.Box3(...bounds.map((corner) => new THREE.Vector3(...corner)));
        geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
        geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
        if (index) geometry.setIndex(new THREE.BufferAttribute(index, 1));
        if (normal) geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
        else geometry.computeVertexNormals();
        if (color) geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
        let appearance;
        if (!groups) appearance = material(undefined, Boolean(color), opacity);
        else if (groups.length === 1) appearance = material(groups[0].color, false);
        else {
            appearance = [];
            for (const { start, count, color: rgb } of groups) {
                const face = material(rgb, false);
                let slot = appearance.indexOf(face);
                if (slot < 0) slot = appearance.push(face) - 1;
                geometry.addGroup(start, count, slot);
            }
        }
        surfaces.add(new THREE.Mesh(geometry, appearance));
    }
    const view = modelViewer(viewport, model, 'iso', false, cameraState);
    let wireframe;
    let edgeTask;
    return {
        ...view,
        async setWireframe(enabled) {
            if (enabled && !wireframe) {
                edgeTask = new AbortController();
                const current = edgeTask;
                const edgeInput = meshes.map(({ position, index }) => ({ position, index }));
                const abort = () => current.abort();
                signal.addEventListener('abort', abort, { once: true });
                try {
                    const edges = await runPreviewTask('edges', { data: edgeInput }, [], current.signal);
                    if (current.signal.aborted) return;
                    wireframe = new THREE.Group();
                    const line = new THREE.LineBasicMaterial({ color: color('--vscode-charts-blue', '#59bce3') });
                    for (const [index, positions] of edges.entries()) {
                        const geometry = new THREE.BufferGeometry();
                        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
                        geometry.boundingSphere = surfaces.children[index].geometry.boundingSphere;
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

function traceLine(points, origin, colorValue) {
    const geometry = new THREE.BufferGeometry();
    const positions = Float32Array.from(points, (value, index) => value - origin[index % 3]);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: colorValue }));
}

export function traceViewer(viewport, trace, initialView, showRapid, fixedPlanes = false, cameraState) {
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
    const lines = new Uint32Array(trace.lines ?? 0);
    const paths = [rapidLine, cuttingLine];
    const byLine = new Map();
    const warnings = new Set((trace.diagnosticEntries ?? []).map((item) => item.line).filter(Boolean));
    const base = paths.map((line) => line?.material.color.clone());
    const warning = new THREE.Color('#ff4141');
    const selected = new THREE.Color('#ffdd33');
    let activeLine;
    let showWarnings = true;
    function paint(i, partial = false) {
        const channel = progress[i * 2 + 2] > progress[i * 2] ? 0 : 1;
        const line = paths[channel];
        if (!line) return;
        const attr = line.geometry.attributes.color;
        const tint =
            activeLine && lines[i] === activeLine
                ? selected
                : showWarnings && warnings.has(lines[i])
                  ? warning
                  : base[channel];
        if (partial) {
            const start = progress[i * 2 + channel];
            attr.addUpdateRange(start * 3, (progress[i * 2 + 2 + channel] - start) * 3);
        }
        for (let v = progress[i * 2 + channel]; v < progress[i * 2 + 2 + channel]; v++)
            attr.setXYZ(v, tint.r, tint.g, tint.b);
    }
    function repaint() {
        for (const line of paths) if (line) line.geometry.attributes.color.clearUpdateRanges();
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
    const view = modelViewer(viewport, group, initialView, fixedPlanes, cameraState);
    function highlightLine(lineNumber) {
        if (!lines.length || activeLine === lineNumber) return false;
        const old = activeLine;
        activeLine = lineNumber;
        for (const key of [old, activeLine]) {
            const indices = byLine.get(key);
            if (typeof indices === 'number') paint(indices, true);
            else indices?.forEach((i) => paint(i, true));
        }
        for (const line of paths) if (line) line.geometry.attributes.color.needsUpdate = true;
        return true;
    }
    function seekTo(index) {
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
        return lines[Math.max(0, offset / 2 - 1)];
    }
    function lineEnd(lineNumber) {
        const indices = byLine.get(lineNumber);
        if (indices === undefined) return;
        if (typeof indices === 'number') return indices + 1;
        return indices[indices.length - 1] + 1;
    }
    function locate(event) {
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
        const hit = ray.intersectObjects(
            paths.filter((line) => line?.visible),
            false,
        )[0];
        if (!hit) return;
        const channel = paths.indexOf(hit.object);
        let low = 0,
            high = motionCount;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (progress[mid * 2 + 2 + channel] <= hit.index) low = mid + 1;
            else high = mid;
        }
        return lines[low];
    }
    return {
        ...view,
        motionCount,
        dashed(enabled) {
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
        style(feed, rapidColor, diagnostics) {
            if (!lines.length) return;
            base[0]?.set(rapidColor);
            base[1]?.set(feed);
            showWarnings = diagnostics;
            repaint();
            view.draw();
        },
        focusLine(lineNumber) {
            if (!lines.length) return;
            const changed = highlightLine(lineNumber);
            const end = lineEnd(lineNumber);
            if (end !== undefined) seekTo(end);
            else if (changed) view.draw();
            return end;
        },
        pick: locate,
        seek: seekTo,
        showRapid(value) {
            if (rapidLine) {
                rapidLine.visible = value;
                view.draw();
            }
        },
    };
}
