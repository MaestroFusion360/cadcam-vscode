// @ts-check
import { required } from '../document/required.js';
// Geometry from MiniCAD app/core/leaders.py (leader_geometry and filled arrow_geometry).
import { L } from '../i18n.js';
import { Geometry as G } from './geometry.js';

export const leaderDefaults = { height: 5, arrowLength: 3, arrowWidth: 1, headStyle: 'filled' };

/**
 * @param {import("../../types.js").Point2} anchor
 * @param {import("../../types.js").Point2} elbow
 * @param {readonly number[]} shelf
 * @returns {import("../../types.js").Point2[]}
 */
export function leaderPlacement(anchor, elbow, [x]) {
    /** @type {import("../../types.js").Point2[]} */
    const points = [anchor, elbow, [required(x), elbow[1]]];
    leaderParts(points);
    return points;
}

/**
 * @param {import("../../types.js").Point2[]} points
 */
export function leaderParts(points, length = 3, width = 1) {
    const [anchor, elbow, shelfEnd] = points;
    if (!anchor || !elbow || !shelfEnd || G.dist(anchor, elbow) < 1e-9 || G.dist(elbow, shelfEnd) < 1e-9)
        throw Error(L('Pick a distinct anchor, elbow and shelf end'));
    const direction = G.unit(G.sub(anchor, elbow));
    if (![length, width].every((value) => Number.isFinite(value) && value > 0))
        throw Error(L('Use positive finite arrow dimensions'));
    const center = G.sub(anchor, G.mul(direction, length));
    const side = G.mul([-direction[1], direction[0]], width / 2);
    return {
        lines: /** @type {[[typeof anchor, typeof elbow],[typeof elbow,typeof shelfEnd]]} */ ([
            [anchor, elbow],
            [elbow, shelfEnd],
        ]),
        head: [anchor, G.add(center, side), G.sub(center, side)],
        shelfEnd,
    };
}
