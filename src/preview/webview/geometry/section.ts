import * as THREE from '../three-view.js';

import { sectionSegments, type Axis, type MeshData } from './section-geometry.js';

export function sectionControl(
    viewport: HTMLElement,
    model: THREE.Group,
    meshes: MeshData[],
    draw: () => void,
    clip: (plane?: THREE.Plane) => void,
) {
    const bounds = new THREE.Box3().setFromObject(model);
    const panel = document.createElement('div');
    panel.className = 'preview-inspector section-control';
    const toggle = document.createElement('button');
    toggle.textContent = document.body.dataset.section ?? 'Section';
    const controls = document.createElement('div');
    controls.className = 'section-fields';
    const axis = document.createElement('select');
    axis.setAttribute('aria-label', document.body.dataset.sectionAxis ?? 'Section axis');
    for (const value of ['x', 'y', 'z']) axis.add(new Option(value.toUpperCase(), value));
    axis.value = 'z';
    const range = document.createElement('input');
    const value = document.createElement('input');
    range.type = 'range';
    value.type = 'number';
    for (const input of [range, value]) {
        input.setAttribute('aria-label', document.body.dataset.sectionPosition ?? 'Position (mm)');
        input.step = 'any';
    }
    const units = document.createElement('span');
    units.textContent = document.body.dataset.mm ?? 'mm';
    const flip = document.createElement('button');
    flip.textContent = '⇄';
    flip.title = document.body.dataset.flipSection ?? 'Reverse section';
    flip.setAttribute('aria-label', flip.title);
    let direction = 1;
    const plane = new THREE.Plane();
    const line = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xff9827 }));
    line.visible = false;
    model.add(line);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame: number | undefined;
    function cancelOutline() {
        clearTimeout(timer);
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = undefined;
    }
    function update() {
        cancelOutline();
        line.visible = false;
        const key = axis.value as Axis;
        const pos = range.valueAsNumber;
        value.value = String(Number(pos.toFixed(5)));
        toggle.setAttribute('aria-pressed', String(!controls.hidden));
        flip.setAttribute('aria-pressed', String(direction < 0));
        plane.normal.set(0, 0, 0);
        plane.normal[key] = direction;
        plane.constant = -direction * (pos + model.position[key]);
        clip(controls.hidden ? undefined : plane);
        draw();
        if (controls.hidden) return;
        // Keep clipping responsive while dragging even on large assemblies.
        timer = setTimeout(() => {
            const calculation = sectionSegments(meshes, key, pos);
            const advance = () => {
                const result = calculation.next();
                if (!result.done) {
                    frame = requestAnimationFrame(advance);
                    return;
                }
                frame = undefined;
                line.geometry.dispose();
                line.geometry = new THREE.BufferGeometry().setAttribute(
                    'position',
                    new THREE.BufferAttribute(result.value, 3),
                );
                line.position
                    .copy(plane.normal)
                    .multiplyScalar(Math.max(1e-5, (bounds.max[key] - bounds.min[key]) * 1e-6));
                line.visible = result.value.length > 0;
                draw();
            };
            advance();
        }, 100);
    }
    function resetAxis() {
        const key = axis.value as Axis;
        const min = bounds.min[key] - model.position[key];
        const max = bounds.max[key] - model.position[key];
        range.min = value.min = String(min);
        range.max = value.max = String(max);
        range.value = String((min + max) / 2);
        update();
    }
    axis.onchange = resetAxis;
    range.oninput = update;
    value.onchange = () => {
        if (Number.isFinite(value.valueAsNumber)) range.value = value.value;
        update();
    };
    value.onkeydown = (event) => {
        if (event.key === 'Enter') value.blur();
    };
    flip.onclick = () => {
        direction *= -1;
        update();
    };
    toggle.onclick = () => {
        controls.hidden = !controls.hidden;
        update();
    };
    controls.hidden = true;
    controls.append(axis, range, value, units, flip);
    panel.append(toggle, controls);
    viewport.append(panel);
    resetAxis();
    return () => {
        cancelOutline();
        panel.remove();
        clip();
    };
}
