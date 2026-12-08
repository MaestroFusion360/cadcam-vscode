import { ViewCube } from './vendor/navigation-cube/index.js';

let documentCube;

function createCube() {
    const host = document.createElement('div');
    host.className = 'view-cube';
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', document.body.dataset.viewCube);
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
    canvas.title = document.body.dataset.viewCube;
    canvas.setAttribute('aria-label', document.body.dataset.viewCube);
    const binding = { host, cube, select: undefined, rotate: undefined };
    cube.on('faceClick', (_face, { position }) => binding.select?.(position));
    cube.on('drag', (x, y) => binding.rotate?.(x, y));
    window.addEventListener('pagehide', () => cube.dispose(), { once: true });
    return binding;
}

export function viewCube(viewport, select, rotate) {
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
