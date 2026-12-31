import { Quaternion, Vector3, type OrthographicCamera } from '../three-view.js';

// In the initial XY view the eye is on the Z axis. Orbiting about world Z
// would only spin the drawing in place. Tilt about the two screen axes instead.
export function orbitTrace(camera: OrthographicCamera, target: Vector3, dx: number, dy: number) {
    const angle = Math.hypot(dx, dy);
    if (!angle) return;
    const axis = new Vector3(-dy, -dx, 0).normalize().applyQuaternion(camera.quaternion);
    const rotation = new Quaternion().setFromAxisAngle(axis, angle);
    camera.position.sub(target).applyQuaternion(rotation).add(target);
    camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion).applyQuaternion(rotation);
    camera.lookAt(target);
}
