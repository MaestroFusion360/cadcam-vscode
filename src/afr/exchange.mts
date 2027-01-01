import type { Color3, LabelTag, OcctKernel, ShapeHandle } from 'occt-wasm';
import { identity, multiply } from './placement.mjs';

export function stepText(bytes: ArrayBuffer | Uint8Array) {
    const text = new TextDecoder().decode(bytes);
    if (!/^\s*ISO-10303-21\s*;/i.test(text) || !/END-ISO-10303-21\s*;/i.test(text))
        throw Error('Expected a complete STEP Part 21 exchange file.');
    return text;
}

export interface Instance {
    path: string[];
    shape: ShapeHandle;
    placement: number[];
    color?: Color3;
    colors: Map<number, Color3>;
}

// Visit occurrences, not just prototypes. Face indices belong to the unplaced
// part, so a repeated instance can reuse its face colors at another location.
export function stepInstances(k: OcctKernel, text: string) {
    const doc = k.importXCAFFromSTEP(text);
    const parts: Instance[] = [];
    function visit(tag: LabelTag, parent: number[], path: string[], inherited?: Color3) {
        if (path.length > 128) throw Error('Invalid STEP assembly nesting.');
        const item = doc.getLabelInfo(tag);
        const ref = item.isComponent ? (doc.getReferredLabel(tag) ?? tag) : tag;
        const part = ref === tag ? item : doc.getLabelInfo(ref);
        const placement = item.isComponent ? multiply(parent, doc.getLocation(tag)) : parent;
        const color = item.hasColor ? item.color : part.hasColor ? part.color : inherited;
        const names = [...path, item.name || part.name || String(tag)];
        if (part.isAssembly) {
            for (const child of doc.getChildren(ref)) visit(child, placement, names, color);
        } else if (part.shapeHandle !== null) {
            const colors = new Map<number, Color3>();
            for (const sub of doc.getSubShapes(ref)) {
                const info = doc.getLabelInfo(sub);
                if (info.hasColor && info.shapeHandle !== null) {
                    for (const i of k.subShapesIndexed(part.shapeHandle, info.shapeHandle, 'face'))
                        if (i >= 0) colors.set(i, info.color);
                }
            }
            parts.push({ shape: part.shapeHandle, path: names, placement, color, colors });
        }
    }
    try {
        for (const tag of doc.getRoots()) visit(tag, identity, []);
        if (!parts.length) throw Error('No STEP geometry found.');
        return parts;
    } finally {
        doc.close();
    }
}
