import { readFile } from 'node:fs/promises';
import { record, strings } from '../core/model';
import { createRequire } from 'node:module';
import type { HeightMap } from '../afr/node';

type Segment = HeightMap['contours'][number]['segments'][number];
type Entity = { type: string; tags: [number, string][] };
const {
    readDxfDocument,
    tagValue,
    isModelEntity,
}: {
    readDxfDocument(text: string): { units: number; entities: Entity[] };
    tagValue(tags: Entity['tags'], code: number): string | undefined;
    isModelEntity(entity: Entity): boolean;
} = createRequire(__filename)('./dxf-document.cjs');

// Only the original untransformed LINE/ARC/CIRCLE output of the TOP exporter.
// Comparing bbox and area alone would accept different profiles.
function matches(segment: Segment, entity: Entity, epsilon: number) {
    const { tags, type } = entity;
    const value = (code: number, fallback?: number) => Number(tagValue(tags, code) ?? fallback);
    if (type !== segment.kind.toUpperCase() || value(210, 0) !== 0 || value(220, 0) !== 0 || value(230, 1) !== 1)
        return false;
    const at = (p: { x: number; y: number }, x: number, y: number) => Math.hypot(p.x - x, p.y - y) <= epsilon;
    const a = segment.start,
        b = segment.end;
    const x = value(10),
        y = value(20);
    if (type === 'LINE')
        return (at(a, x, y) && at(b, value(11), value(21))) || (at(b, x, y) && at(a, value(11), value(21)));
    if (!('center' in segment) || !at(segment.center, x, y) || !(Math.abs(segment.radius - value(40)) <= epsilon))
        return false;
    if (type === 'CIRCLE') return true;
    const endpoint = (p: typeof a, code: number) => {
        const angle = (value(code) * Math.PI) / 180;
        return at(p, x + value(40) * Math.cos(angle), y + value(40) * Math.sin(angle));
    };
    return segment.sweep > 0 ? endpoint(a, 50) && endpoint(b, 51) : endpoint(b, 50) && endpoint(a, 51);
}

export async function matchTop(map: HeightMap, path: string, details: unknown[]) {
    const document = readDxfDocument(await readFile(path, 'utf8'));
    if (document.units !== 4) return [];
    const entities = new Map(document.entities.filter(isModelEntity).map((e) => [tagValue(e.tags, 5)?.trim(), e]));
    const groups = details.flatMap((group) => {
        if (
            !record(group) ||
            !strings(group.handles) ||
            group.closed !== true ||
            group.problem ||
            group.layer !== '3D_TOP'
        )
            return [];
        return [group.handles];
    });
    return map.contours.map(({ id, ordered, segments }) => {
        const found = groups.filter((handles) => {
            if (!ordered || handles.length !== segments.length) return false;
            const remaining = new Set(handles);
            return segments.every((segment) => {
                const choices = [...remaining].filter((handle) => {
                    const e = entities.get(handle);
                    return e && matches(segment, e, map.precision.linear);
                });
                return choices.length === 1 && remaining.delete(choices[0]);
            });
        });
        return found.length === 1
            ? { contour: id, handles: found[0] }
            : { contour: id, reason: found.length ? 'ambiguous' : 'noExactMatch' };
    });
}
