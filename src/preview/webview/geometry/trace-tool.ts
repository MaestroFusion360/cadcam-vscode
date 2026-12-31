import * as THREE from '../three-view.js';
import { millingToolProfile, turningToolPolygon } from './tool-geometry.js';
import type { CamTool } from '../../../../types/protocol/preview.js';

export function traceToolMesh(tool: CamTool) {
    const material = new THREE.MeshBasicMaterial({
        color: 0xe3aa37,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
    });
    if (tool.insert) {
        const points = turningToolPolygon(tool.insert).map(([r, z]) => new THREE.Vector2(z, r));
        return new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(points)), material);
    }
    const profile = millingToolProfile(tool).map(([z, r]) => new THREE.Vector2(r, z));
    const last = profile.at(-1);
    if (last) profile.push(new THREE.Vector2(0, last.y));
    profile.unshift(new THREE.Vector2(0, 0));
    const geometry = new THREE.LatheGeometry(profile, 48);
    geometry.rotateX(Math.PI / 2);
    if (Number(tool.body_length) > 0 && profile.length >= 5) {
        // The shared profile ends with the shank transition and the shank end.
        const colors = [];
        const gold = new THREE.Color(0xe3aa37);
        const steel = new THREE.Color(0x94999f);
        for (let i = 0; i < geometry.attributes.position.count; i++) {
            const color = i % profile.length >= profile.length - 3 ? steel : gold;
            colors.push(color.r, color.g, color.b);
        }
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        material.color.set(0xffffff);
        material.vertexColors = true;
    }
    return new THREE.Mesh(geometry, material);
}
