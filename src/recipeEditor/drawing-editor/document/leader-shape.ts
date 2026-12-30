import { required } from '../document/required.js';
import { Geometry as G } from '../geometry/geometry.js';
import { leaderParts } from '../geometry/leader.js';
import { toUnit } from '../../shared/core/math.js';
import { L } from '../i18n.js';
import { defaultDrawingFont } from '../geometry/font-programs.js';

const { add, sub } = G;

// Converts a stored leader into the drawable lines, arrowhead and text box.
/**
 * @param {import("../types.js").LeaderShape} entity
 */
export function leaderDrawing(entity: import('../types.js').LeaderShape) {
    if (entity.arrowLength === undefined) {
        const end = entity.points.at(-1);
        if (!end) throw Error(L('Invalid document'));
        return {
            lines: entity.points.slice(1).map((end, index) => [required(entity.points[index]), end]),
            head: [],
            text: {
                p: end,
                gostFont: entity.gostFont ?? defaultDrawingFont(),
                height: entity.height,
                text: entity.text,
                angle: entity.angle || 0,
            },
        };
    }
    const { lines, head, shelfEnd } = leaderParts(entity.points, entity.arrowLength, entity.arrowWidth);
    const [elbow] = required(lines[1]);
    const direction = toUnit(sub(shelfEnd, elbow), L('Points must be distinct'));
    const normal = direction[0] < 0 ? [direction[1], -direction[0]] : [-direction[1], direction[0]];
    return {
        lines,
        head,
        headStyle: entity.headStyle ?? 'filled',
        text: {
            p: add(G.mul(add(elbow, shelfEnd), 0.5), G.mul(normal, entity.height * 0.2)),
            height: entity.height,
            gostFont: entity.gostFont ?? defaultDrawingFont(),
            text: entity.text,
            angle: entity.angle || 0,
            align: 'center',
        },
    };
}
