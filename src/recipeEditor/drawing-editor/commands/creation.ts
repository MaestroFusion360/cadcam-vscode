// Draw commands whose creation panel mirrors the post-creation geometry
// properties. The remaining Draw tools still expose their native construction
// controls, but those controls live in the same property bar.
export const CREATION_GEOMETRY_MODES = new Set([
    'Line',
    'Horizontal',
    'Vertical',
    'Rectangle',
    'Rectangle from center',
    'Circle',
    'Circle 2 points',
    'Circle 3 points',
    'Arc 3 points',
    'Arc 2 points + R',
    'Arc angles',
    'Ellipse',
    'Point',
]);

export const CREATION_FALLBACK_MODES = new Set([
    'Parallel line',
    'Perpendicular line',
    'Tangent line',
    'Polyline',
    'Regular polygon',
    'Spline',
]);

export const CREATION_PANEL_MODES = new Set([...CREATION_GEOMETRY_MODES, ...CREATION_FALLBACK_MODES]);

/** @type {Record<string, string[]>} */
export const CREATION_OPTIONS: Record<string, string[]> = {
    Line: ['infinite'],
    Horizontal: ['infinite'],
    Vertical: ['infinite'],
    'Rectangle from center': ['axes'],
    Circle: ['axes'],
    'Circle 2 points': ['axes'],
    'Circle 3 points': ['axes'],
    'Arc 2 points + R': ['side'],
};
