import { Vector3 } from '../three-view.js';
import { ViewCube } from '../vendor/navigation-cube/index.js';

type Camera = import('three').Camera;
type ViewDirection = { x: number; y: number; z: number };
type CadOrbitControls = {
    object: Camera & { zoom: number };
    target: Vector3;
    enableDamping: boolean;
    update(): void;
};
type ViewCubeBinding = {
    host: HTMLDivElement;
    cube: ViewCube;
    select: ((position: Vector3) => void) | undefined;
    rotate: ((x: number, y: number) => void) | undefined;
};

let documentCube: ViewCubeBinding | undefined;

export function orientCadView(
    controls: CadOrbitControls,
    position: ViewDirection,
    options: { center?: Vector3; distance?: number; zoom?: number } = {},
): void {
    const { center = controls.target, distance, zoom } = options;
    const camera = controls.object;
    const target = center.clone();
    const direction = new Vector3(position.x, position.y, position.z).normalize();
    if (!direction.lengthSq()) return;
    // Keep the same screen-up meridian at both poles.
    if (Math.hypot(direction.x, direction.y) < 1e-9) direction.y = -1e-6;
    const radius = distance ?? (camera.position.distanceTo(controls.target) || 1);
    const damping = controls.enableDamping;
    // Consume pending orbit and pan motion before snapping to the fixed view.
    if (damping) {
        controls.enableDamping = false;
        controls.update();
    }
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(direction.normalize(), radius);
    if (zoom !== undefined) camera.zoom = zoom;
    controls.update();
    controls.enableDamping = damping;
}

function createCube(): ViewCubeBinding {
    const host = document.createElement('div');
    host.className = 'view-cube';
    host.setAttribute('role', 'group');
    const label = document.body.dataset.viewCube ?? '';
    host.setAttribute('aria-label', label);
    const container = document.createElement('div');
    host.append(container);
    const cube = new ViewCube({
        container,
        coordinateSystem: 'Z-up',
        size: 120,
        edgeSize: 2,
        colors: { main: 0xc3cbd3, outline: 0x67788b, hover: 0x70b6ea },
        font: { family: 'Arial Narrow, sans-serif', size: 54 },
    });
    const canvas = host.querySelector('canvas');
    if (!canvas) throw new Error('View cube canvas was not created');
    canvas.title = label;
    canvas.setAttribute('aria-label', label);
    const binding: ViewCubeBinding = { host, cube, select: undefined, rotate: undefined };
    cube.on('faceClick', (_face, { position }) => binding.select?.(position));
    cube.on('drag', (x, y) => binding.rotate?.(x, y));
    window.addEventListener('pagehide', () => cube.dispose(), { once: true });
    return binding;
}

export function viewCube(
    viewport: HTMLElement,
    select: (position: Vector3) => void,
    rotate: (x: number, y: number) => void,
): { draw(camera: Camera): void; dispose(): void } {
    const binding = (documentCube ??= createCube());
    binding.select = select;
    binding.rotate = rotate;
    viewport.append(binding.host);
    return {
        draw(camera) {
            binding.cube.update(camera);
        },
        dispose() {
            binding.select = undefined;
            binding.rotate = undefined;
            binding.host.remove();
        },
    };
}
