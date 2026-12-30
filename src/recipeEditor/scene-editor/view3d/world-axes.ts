const AXIS_LENGTH = 48;
/** @type {[string, string, import("../../types.js").Point3][]} */
const AXES: [string, string, import('../../types.js').Point3][] = [
    ['X', '#e02020', [1, 0, 0]],
    ['Y', '#159447', [0, 1, 0]],
    ['Z', '#1769d2', [0, 0, 1]],
];

/**
 * @param {import("../types.js").ThreeModule} THREE
 * @param {HTMLElement} viewport
 */
export function createWorldAxes(THREE: import('../types.js').ThreeModule, viewport: HTMLElement) {
    const group = new THREE.Group();
    const axisLabels = document.createElement('div');
    axisLabels.className = 'world-axis-labels';
    axisLabels.setAttribute('aria-hidden', 'true');
    viewport.append(axisLabels);

    /**
     * @param {import("three").BufferGeometry} geometry
     * @param {import("three").ColorRepresentation} color
     * @param {number} order
     */
    function mesh(geometry: import('three').BufferGeometry, color: import('three').ColorRepresentation, order: number) {
        const object = new THREE.Mesh(
            geometry,
            new THREE.MeshBasicMaterial({
                color,
                transparent: true,
                depthTest: false,
                depthWrite: false,
                toneMapped: false,
            }),
        );
        object.renderOrder = order;
        return object;
    }

    const shaftGeometry = new THREE.CylinderGeometry(0.022, 0.022, 0.72, 18);
    const headGeometry = new THREE.ConeGeometry(0.075, 0.28, 18);
    const up = new THREE.Vector3(0, 1, 0);
    const labels = AXES.map(([axis, color, coordinates]) => {
        const direction = new THREE.Vector3(...coordinates);
        const arrow = new THREE.Group();
        const shaft = mesh(shaftGeometry, color, 1);
        shaft.position.y = 0.36;
        const head = mesh(headGeometry, color, 1);
        head.position.y = 0.86;
        arrow.add(shaft, head);
        arrow.quaternion.setFromUnitVectors(up, direction);
        group.add(arrow);

        const label = document.createElement('span');
        label.textContent = axis;
        label.style.color = color;
        axisLabels.append(label);
        return { label, direction };
    });
    group.add(mesh(new THREE.SphereGeometry(0.055, 18, 12), '#ffd400', 2));
    const screen = new THREE.Vector3();

    /**
     * @param {import("three").OrthographicCamera} camera
     * @param {number} width
     * @param {number} height
     */
    function update(camera: import('three').OrthographicCamera, width: number, height: number) {
        if (!width || !height) return;
        const scale = (AXIS_LENGTH * (camera.top - camera.bottom)) / (height * camera.zoom);
        group.scale.setScalar(scale);
        camera.updateMatrixWorld();
        for (const { label, direction } of labels) {
            screen
                .copy(direction)
                .multiplyScalar(scale * 1.12)
                .project(camera);
            const x = ((screen.x + 1) * width) / 2;
            const y = ((1 - screen.y) * height) / 2;
            label.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
        }
    }

    return { group, update, dispose: () => axisLabels.remove() };
}
