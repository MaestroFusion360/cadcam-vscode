import type { Tool } from './library';

/** Plain words match translated labels. Dimension tokens match native values before display rounding. */
export function toolSearch(query: string) {
    const tests = query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .map((token) => {
            const parsed = /^(t|d|ø|⌀|fl|bl|l|w|r|z|fz)(>=|<=|>|<|=)?(\d+(?:[.,]\d+)?)$/.exec(token);
            if (!parsed) return (_tool: Tool, text: string) => text.includes(token);
            const [, key, op, number] = parsed;
            const target = Number(number.replace(',', '.'));
            return (tool: Tool) => {
                const insert = tool.insert;
                const value = {
                    t: tool.number,
                    fl: tool.flute_length,
                    bl: tool.body_length,
                    l: insert?.insert_length ?? tool.length,
                    w: insert?.shape === 'groove' ? insert.groove_width : undefined,
                    r: insert?.nose_radius ?? tool.corner_radius,
                    z: tool.z,
                    fz: tool.fz,
                    d: insert?.shape === 'drill' ? insert.drill_diameter : tool.diameter,
                }[key === 'ø' || key === '⌀' ? 'd' : key];
                if (!Number.isFinite(value)) return false;
                switch (op) {
                    case '>=':
                        return value >= target;
                    case '<=':
                        return value <= target;
                    case '>':
                        return value > target;
                    case '<':
                        return value < target;
                    default:
                        return value === target;
                }
            };
        });
    return (tool: Tool, text: string) => tests.every((test) => test(tool, text));
}
