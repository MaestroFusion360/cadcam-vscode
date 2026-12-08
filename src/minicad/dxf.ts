import { t } from '../localization';

/**
 * One DXF reader for the editor's 2D canvas. It is a viewer parser, not a
 * geometry engine: it extracts drawable entities and handles from the ASCII
 * DXF written by MiniCAD. The webview never parses DXF itself.
 */

export interface LineSegment {
    kind: 'line';
    start: [number, number];
    end: [number, number];
}

export interface ArcSegment {
    kind: 'arc';
    center: [number, number];
    radius: number;
    startAngle: number;
    endAngle: number;
    counterClockwise: boolean;
    start: [number, number];
    end: [number, number];
}

export type Segment = LineSegment | ArcSegment;

export interface DxfEntity {
    handle: string;
    type: string;
    layer: string;
    segments: Segment[];
    closed?: boolean;
    text?: { value: string; insert: [number, number]; height: number; rotation: number };
    insert?: [number, number];
    block?: string;
    exploded?: boolean;
    scale?: [number, number, number];
    rotation?: number;
    bounds?: [number, number, number, number];
}

export interface DxfDrawing {
    entities: DxfEntity[];
    layers: { name: string }[];
    bounds?: [number, number, number, number];
    warnings: string[];
}

type Pair = [number, string];

function pairsOf(text: string): Pair[] {
    // Tolerate a UTF-8 BOM and comment lines. Empty group values (for example
    // the xref path in a BLOCK header) are significant and must be preserved.
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    const pairs: Pair[] = [];
    let index = 0;
    while (index < lines.length) {
        const codeLine = lines[index++].trim();
        if (!codeLine || codeLine.startsWith(';')) continue;
        const code = Number(codeLine);
        if (!Number.isInteger(code)) continue;
        pairs.push([code, (lines[index++] ?? '').trim()]);
    }
    return pairs;
}

function first(pairs: Pair[], code: number): string | undefined {
    return pairs.find(([key]) => key === code)?.[1];
}

function all(pairs: Pair[], code: number): string[] {
    return pairs.filter(([key]) => key === code).map(([, value]) => value);
}

function num(pairs: Pair[], code: number): number | undefined {
    const value = Number(first(pairs, code));
    return Number.isFinite(value) ? value : undefined;
}

function point(pairs: Pair[], x: number, y: number): [number, number] | undefined {
    const px = num(pairs, x);
    const py = num(pairs, y);
    return px === undefined || py === undefined ? undefined : [px, py];
}

function normal(degrees: number) {
    let value = degrees % 360;
    if (value < 0) value += 360;
    return value;
}

export function bulgeSegment(start: [number, number], end: [number, number], bulge: number): Segment {
    if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-12) return { kind: 'line', start, end };
    const theta = 4 * Math.atan(bulge);
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-12) return { kind: 'line', start, end };
    const mid: [number, number] = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
    const left: [number, number] = [-dy / chord, dx / chord];
    const offset = chord / (2 * Math.tan(theta / 2));
    const center: [number, number] = [mid[0] + left[0] * offset, mid[1] + left[1] * offset];
    const radius = Math.hypot(start[0] - center[0], start[1] - center[1]);
    return {
        kind: 'arc',
        center,
        radius,
        startAngle: normal((Math.atan2(start[1] - center[1], start[0] - center[0]) * 180) / Math.PI),
        endAngle: normal((Math.atan2(end[1] - center[1], end[0] - center[0]) * 180) / Math.PI),
        counterClockwise: theta > 0,
        start,
        end,
    };
}

function boundsOf(entity: DxfEntity): [number, number, number, number] | undefined {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const add = ([x, y]: [number, number]) => {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    };
    for (const segment of entity.segments) {
        add(segment.start);
        add(segment.end);
        if (segment.kind === 'arc') {
            add([segment.center[0] - segment.radius, segment.center[1] - segment.radius]);
            add([segment.center[0] + segment.radius, segment.center[1] + segment.radius]);
        }
    }
    if (entity.text) add(entity.text.insert);
    if (entity.insert) add(entity.insert);
    if (!Number.isFinite(minX)) return undefined;
    return [minX, minY, maxX, maxY];
}

function withBounds(entity: DxfEntity): DxfEntity {
    const bounds = boundsOf(entity);
    return bounds ? { ...entity, bounds } : entity;
}

function makeEntity(type: string, pairs: Pair[]): DxfEntity | undefined {
    const handle = (first(pairs, 5) ?? '').toUpperCase();
    const layerName = first(pairs, 8) || '0';
    if (!handle) return undefined;
    if (type === 'LINE') {
        const start = point(pairs, 10, 20);
        const end = point(pairs, 11, 21);
        return start && end
            ? withBounds({ handle, type, layer: layerName, segments: [{ kind: 'line', start, end }] })
            : undefined;
    }
    if (type === 'CIRCLE') {
        const center = point(pairs, 10, 20);
        const radius = num(pairs, 40);
        if (!center || radius === undefined || radius <= 0) return undefined;
        return withBounds({
            handle,
            type,
            layer: layerName,
            closed: true,
            segments: [
                {
                    kind: 'arc',
                    center,
                    radius,
                    startAngle: 0,
                    endAngle: 360,
                    counterClockwise: true,
                    start: [center[0] + radius, center[1]],
                    end: [center[0] + radius, center[1]],
                },
            ],
        });
    }
    if (type === 'ARC') {
        const center = point(pairs, 10, 20);
        const radius = num(pairs, 40);
        const startAngle = num(pairs, 50);
        const endAngle = num(pairs, 51);
        if (!center || radius === undefined || radius <= 0 || startAngle === undefined || endAngle === undefined)
            return undefined;
        const at = (degrees: number): [number, number] => [
            center[0] + radius * Math.cos((degrees * Math.PI) / 180),
            center[1] + radius * Math.sin((degrees * Math.PI) / 180),
        ];
        return withBounds({
            handle,
            type,
            layer: layerName,
            segments: [
                {
                    kind: 'arc',
                    center,
                    radius,
                    startAngle: normal(startAngle),
                    endAngle: normal(endAngle),
                    counterClockwise: true,
                    start: at(startAngle),
                    end: at(endAngle),
                },
            ],
        });
    }
    if (type === 'LWPOLYLINE') {
        const vertices: { point: [number, number]; bulge: number }[] = [];
        let current: { point: [number, number]; bulge: number } | undefined;
        for (const [code, raw] of pairs) {
            if (code === 10) {
                current = { point: [Number(raw), 0], bulge: 0 };
                vertices.push(current);
            } else if (code === 20 && current) current.point[1] = Number(raw);
            else if (code === 42 && current) current.bulge = Number(raw);
        }
        if (vertices.length < 2) return undefined;
        const closed = ((num(pairs, 70) ?? 0) & 1) === 1;
        const segments: Segment[] = [];
        for (let index = 0; index < vertices.length - (closed ? 0 : 1); index += 1) {
            const from = vertices[index];
            const to = vertices[(index + 1) % vertices.length];
            segments.push(bulgeSegment(from.point, to.point, from.bulge));
        }
        return withBounds({ handle, type, layer: layerName, closed, segments });
    }
    if (type === 'TEXT' || type === 'MTEXT') {
        const insert = point(pairs, 10, 20);
        if (!insert) return undefined;
        const value = (type === 'MTEXT' ? [...all(pairs, 3), first(pairs, 1) ?? ''].join('') : (first(pairs, 1) ?? ''))
            .replace(/\\P/gi, '\n')
            .replace(/\\[A-Za-z][^;]*;/g, '')
            .replace(/[{}]/g, '')
            .trim();
        return withBounds({
            handle,
            type,
            layer: layerName,
            segments: [],
            text: { value, insert, height: num(pairs, 40) ?? 2.5, rotation: num(pairs, 50) ?? 0 },
        });
    }
    if (type === 'INSERT') {
        const insert = point(pairs, 10, 20);
        if (!insert) return undefined;
        const block = first(pairs, 2);
        const scale: [number, number, number] = [num(pairs, 41) ?? 1, num(pairs, 42) ?? 1, num(pairs, 43) ?? 1];
        return withBounds({
            handle,
            type,
            layer: layerName,
            segments: [],
            insert,
            ...(block ? { block } : {}),
            scale,
            rotation: num(pairs, 50) ?? 0,
        });
    }
    return undefined;
}

export function parseDxf(text: string): DxfDrawing {
    if (!text.trim()) throw new Error(t('The drawing file is empty.'));
    if (/^AutoCAD Binary DXF/i.test(text.slice(0, 40)))
        throw new Error(t('Binary DXF is not supported by the canvas.'));
    const pairs = pairsOf(text);
    const entities: DxfEntity[] = [];
    const warnings = new Set<string>();
    const layers = new Set<string>();
    const blocks = new Map<string, { base: [number, number]; entities: DxfEntity[] }>();
    let section = '';
    let current: { type: string; pairs: Pair[] } | undefined;
    let table: { type: string; pairs: Pair[] } | undefined;

    const finishTable = () => {
        if (table && table.type === 'LAYER') {
            const name = first(table.pairs, 2);
            if (name) layers.add(name);
        }
        table = undefined;
    };

    const finish = () => {
        if (!current) return;
        if (current.type !== 'LAYER' && current.type !== 'TABLE' && current.type !== 'ENDTAB') {
            const entity = makeEntity(current.type, current.pairs);
            if (entity) {
                entities.push(entity);
                layers.add(entity.layer);
            } else if (!['SECTION', 'ENDSEC', 'EOF', 'VERTEX', 'SEQEND', 'POLYLINE'].includes(current.type)) {
                warnings.add(current.type);
            }
        }
        current = undefined;
    };

    for (const [code, value] of pairs) {
        if (code === 0 && value === 'SECTION') {
            finish();
            finishTable();
            section = 'PENDING';
            continue;
        }
        if (code === 2 && section === 'PENDING') {
            section = value;
            continue;
        }
        if (code === 0 && value === 'ENDSEC') {
            finish();
            finishTable();
            section = '';
            continue;
        }
        if (section === 'TABLES') {
            if (code === 0) {
                finishTable();
                table = { type: value, pairs: [] };
            } else if (table) {
                table.pairs.push([code, value]);
            }
            continue;
        }
        if (code === 0 && section === 'ENTITIES') {
            finish();
            current = { type: value, pairs: [] };
            continue;
        }
        if (code === 0 && section !== 'ENTITIES') {
            finish();
            continue;
        }
        if (current) current.pairs.push([code, value]);
    }
    finish();
    finishTable();
    for (let index = 0; index < pairs.length; index += 1) {
        const [code, value] = pairs[index];
        if (code !== 0 || value !== 'BLOCK') continue;
        let cursor = index + 1;
        const header: Pair[] = [];
        while (cursor < pairs.length && pairs[cursor][0] !== 0) header.push(pairs[cursor++]);
        const blockEntities: DxfEntity[] = [];
        while (cursor < pairs.length && !(pairs[cursor][0] === 0 && pairs[cursor][1] === 'ENDBLK')) {
            if (pairs[cursor][0] === 0) {
                const type = pairs[cursor][1];
                cursor += 1;
                const entityPairs: Pair[] = [];
                while (cursor < pairs.length && pairs[cursor][0] !== 0) entityPairs.push(pairs[cursor++]);
                const entity = makeEntity(type, entityPairs);
                if (entity) blockEntities.push(entity);
            } else {
                cursor += 1;
            }
        }
        const name = first(header, 2);
        if (name && !name.startsWith('*')) {
            blocks.set(name, { base: point(header, 10, 20) ?? [0, 0], entities: blockEntities });
        }
        index = cursor;
    }

    interface Placement {
        base: [number, number];
        scale: [number, number];
        rotation: number;
        translate: [number, number];
        handle: string;
        layer: string;
    }

    const place = (value: [number, number], placement: Placement): [number, number] => {
        const dx = (value[0] - placement.base[0]) * placement.scale[0];
        const dy = (value[1] - placement.base[1]) * placement.scale[1];
        const angle = (placement.rotation * Math.PI) / 180;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        return [placement.translate[0] + dx * cos - dy * sin, placement.translate[1] + dx * sin + dy * cos];
    };

    const placeEntity = (entity: DxfEntity, placement: Placement): DxfEntity | undefined => {
        if (entity.type === 'INSERT') return undefined;
        const layer = entity.layer === '0' ? placement.layer : entity.layer;
        const segments: Segment[] = entity.segments.map((segment) => {
            if (segment.kind === 'line') {
                return { ...segment, start: place(segment.start, placement), end: place(segment.end, placement) };
            }
            const scale = Math.abs(placement.scale[0]);
            return {
                ...segment,
                center: place(segment.center, placement),
                radius: segment.radius * scale,
                startAngle: segment.startAngle + placement.rotation,
                endAngle: segment.endAngle + placement.rotation,
                start: place(segment.start, placement),
                end: place(segment.end, placement),
            };
        });
        return withBounds({
            ...entity,
            handle: placement.handle || entity.handle,
            layer,
            segments,
            ...(placement.handle ? { exploded: true } : {}),
            ...(entity.text
                ? {
                      text: {
                          ...entity.text,
                          insert: place(entity.text.insert, placement),
                          height: entity.text.height * Math.abs(placement.scale[0]),
                          rotation: entity.text.rotation + placement.rotation,
                      },
                  }
                : {}),
            ...(entity.insert ? { insert: place(entity.insert, placement) } : {}),
        });
    };

    const expanded: DxfEntity[] = [];
    const expand = (entity: DxfEntity, placement: Placement, depth: number) => {
        if (depth > 12) return;
        if (entity.type === 'INSERT') {
            const definition = entity.block ? blocks.get(entity.block) : undefined;
            if (!definition) return;
            const scale: [number, number] = [
                placement.scale[0] * (entity.scale?.[0] ?? 1),
                placement.scale[1] * (entity.scale?.[1] ?? 1),
            ];
            const child: Placement = {
                base: definition.base,
                scale,
                rotation: placement.rotation + (entity.rotation ?? 0),
                translate: place(entity.insert ?? [0, 0], placement),
                handle: placement.handle || entity.handle,
                layer: entity.layer === '0' ? placement.layer : entity.layer,
            };
            for (const childEntity of definition.entities) expand(childEntity, child, depth + 1);
            return;
        }
        const placed = placeEntity(entity, placement);
        if (placed) {
            expanded.push(placed);
            layers.add(placed.layer);
        }
    };

    const topLevel: Placement = { base: [0, 0], scale: [1, 1], rotation: 0, translate: [0, 0], handle: '', layer: '0' };
    for (const entity of entities) {
        if (entity.type === 'INSERT') {
            const definition = entity.block ? blocks.get(entity.block) : undefined;
            if (!definition) continue;
            const placement: Placement = {
                base: definition.base,
                scale: [entity.scale?.[0] ?? 1, entity.scale?.[1] ?? 1],
                rotation: entity.rotation ?? 0,
                translate: entity.insert ?? [0, 0],
                handle: entity.handle,
                layer: entity.layer,
            };
            for (const blockEntity of definition.entities) expand(blockEntity, placement, 0);
        } else {
            expand(entity, topLevel, 0);
        }
    }

    const drawable = expanded.filter((entity) => entity.segments.length || entity.text || entity.insert);
    const bounds = drawable.reduce<[number, number, number, number] | undefined>((accumulator, entity) => {
        if (!entity.bounds) return accumulator;
        return accumulator
            ? [
                  Math.min(accumulator[0], entity.bounds[0]),
                  Math.min(accumulator[1], entity.bounds[1]),
                  Math.max(accumulator[2], entity.bounds[2]),
                  Math.max(accumulator[3], entity.bounds[3]),
              ]
            : [...entity.bounds];
    }, undefined);
    return { entities: drawable, layers: [...layers].map((name) => ({ name })), bounds, warnings: [...warnings] };
}
