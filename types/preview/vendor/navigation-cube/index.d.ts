import type { Camera, Vector3 } from 'three';
export class ViewCube {
    constructor(options: {
        container: HTMLElement;
        coordinateSystem: string;
        size: number;
        edgeSize: number;
        [key: string]: unknown;
    });
    on(event: 'faceClick', listener: (face: unknown, data: { position: Vector3 }) => void): void;
    on(event: 'drag', listener: (x: number, y: number) => void): void;
    dispose(): void;
    update(camera: Camera): void;
}
