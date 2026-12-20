import type { Shape } from '../resources/recipe-editor/drawing-editor/types.js';
declare function accept(shape: Shape): void;
// @ts-expect-error Angular dimensions require a center.
accept({ kind: 'dimension', dim: 'angular', a: [1, 0], b: [0, 1], p: [2, 2] });
// @ts-expect-error Leaders require at least two points.
accept({ kind: 'leader', points: [[0, 0]], text: 'A', height: 1 });
// @ts-expect-error An arrow requires a third point.
accept({
    kind: 'leader',
    points: [
        [0, 0],
        [1, 1],
    ],
    arrowLength: 1,
    text: 'A',
    height: 1,
});
accept({
    kind: 'hatch',
    loops: [
        {
            kind: 'polyline',
            // @ts-expect-error Hatch loops must be closed.
            closed: false,
            vertices: [
                [0, 0, 0],
                [1, 1, 0],
            ],
        },
    ],
});
// @ts-expect-error Cubic splines need four control points.
accept({
    kind: 'spline',
    points: [
        [1, 1],
        [2, 2],
        [3, 3],
    ],
});
// @ts-expect-error A contour needs two vertices.
accept({ kind: 'line', closed: false, vertices: [[1, 1, 0]] });
// @ts-expect-error A hatch must contain a loop.
accept({ kind: 'hatch', loops: [] });
