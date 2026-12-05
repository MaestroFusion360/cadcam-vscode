import { FACES, ViewCube } from './vendor/navigation-cube/index.js';

const views = new Map([
    [FACES.TOP, 'xy'],
    [FACES.BOTTOM, '-xy'],
    [FACES.FRONT, 'xz'],
    [FACES.BACK, '-xz'],
    [FACES.RIGHT, 'yz'],
    [FACES.LEFT, '-yz'],
]);

export function viewCube(viewport, select) {
    const host = document.createElement('div');
    host.className = 'view-cube';
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', document.body.dataset.viewCube);
    const container = document.createElement('div');
    host.append(container);
    viewport.append(host);
    const cube = new ViewCube({
        container,
        coordinateSystem: 'Z-up',
        size: 100,
        edgeSize: 2,
        colors: { main: 0xc3cbd3, outline: 0x67788b, hover: 0x70b6ea },
        font: { family: 'Arial Narrow, sans-serif', size: 54 },
    });
    const canvas = host.querySelector('canvas');
    canvas.title = document.body.dataset.viewCube;
    canvas.setAttribute('aria-label', document.body.dataset.viewCube);
    cube.on('faceClick', (face) => select(views.get(face) ?? 'iso'));
    return {
        draw(camera) {
            cube.update(camera);
        },
        dispose() {
            cube.dispose();
            host.remove();
        },
    };
}
