import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { record } from '../core/model';
import { nativeArgv, nativeCommand, NativeValue } from '../commands/nativeCommands';
import { withRecipeFile, writeNativeRecipe } from '../minicad/nativeRecipe';
import { isToolKind, ToolKind } from './rules';

export interface LibraryTool {
    key: string;
    kind: ToolKind;
    tool: Record<string, unknown>;
}
export interface LibrarySnapshot {
    database: string;
    tools: LibraryTool[];
}
export type LibraryCall = (args: string[]) => Promise<unknown>;
export const millingTypes = [
    'mill_flat',
    'mill_bull',
    'mill_ball',
    'taper_ball_mill',
    'face_mill',
    'slot_mill',
    'chamfer_mill',
    'drill',
    'tap',
    'thread_mill',
];
export const insertTypes = ['diamond_80', 'diamond_35', 'groove', 'thread', 'drill'];
export const nativeMillingFields = [
    'number',
    'name',
    'type',
    'diameter',
    'h',
    'd',
    'tool_angle',
    'tip_diameter',
    'length',
    'flute_length',
    'body_length',
    'shank_diameter',
    'corner_radius',
    'taper_angle',
    'tip_angle',
    'thread_root_diameter',
    'thread_angle',
    'thread_tip_width',
    'spindle_direction',
];
export const nativeInsertFields = [
    'number',
    'shape',
    'application',
    'nose_radius',
    'insert_length',
    'groove_width',
    'orientation',
    'drill_diameter',
];
const optionalMillingFields = ['z', 'fz'];
const nativeTurningFields = ['number', 'name', 'insert', 'spindle_direction'];
const keyValid = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
export const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function toolDefinition(kind: ToolKind, value: unknown): Record<string, unknown> {
    if (
        !record(value) ||
        typeof value.name !== 'string' ||
        !value.name.trim() ||
        !positive(value.number) ||
        !Number.isInteger(value.number) ||
        value.number > (kind === 'turning' ? 99 : 9999) ||
        !['cw', 'ccw'].includes(String(value.spindle_direction))
    )
        throw Error('Invalid native tool definition.');
    const allowed = kind === 'milling' ? [...nativeMillingFields, ...optionalMillingFields] : nativeTurningFields;
    if (Object.keys(value).some((key) => !allowed.includes(key)))
        throw Error('Only supported native tool fields are allowed.');
    if (kind === 'turning') {
        if (
            !record(value.insert) ||
            value.insert.number !== value.number ||
            !insertTypes.includes(String(value.insert.shape)) ||
            !['od', 'id', 'face'].includes(String(value.insert.application)) ||
            Object.keys(value.insert).some((key) => !nativeInsertFields.includes(key)) ||
            nativeInsertFields
                .filter((key) => !['shape', 'application'].includes(key))
                .some((key) => !finite((value.insert as Record<string, unknown>)[key]))
        )
            throw Error('Invalid native turning insert.');
    } else {
        if (
            !millingTypes.includes(String(value.type)) ||
            nativeMillingFields
                .filter((key) => !['name', 'type', 'spindle_direction'].includes(key))
                .some((key) => !finite(value[key]))
        )
            throw Error('Invalid native milling tool geometry.');
        if (value.z != null && (!positive(value.z) || !Number.isInteger(value.z)))
            throw Error('Invalid milling tool tooth count (z).');
        if (value.fz != null && !positive(value.fz)) throw Error('Invalid milling tool feed per tooth (fz).');
        const tool = { ...value };
        for (const key of optionalMillingFields) if (tool[key] == null) delete tool[key];
        return tool;
    }
    // MiniCAD remains responsible for complete geometry validation.
    return value;
}

export function parseLibrary(value: unknown): LibrarySnapshot {
    if (
        !record(value) ||
        value.status !== 'ok' ||
        typeof value.database !== 'string' ||
        !value.database ||
        !Array.isArray(value.tools)
    )
        throw Error('Invalid MiniCAD tool library response.');
    const keys = new Set<string>();
    const tools = value.tools.map((entry: unknown): LibraryTool => {
        if (!record(entry) || !keyValid(entry.key) || !isToolKind(entry.kind)) throw Error('Invalid tool record.');
        const id = entry.kind + ':' + entry.key;
        if (keys.has(id)) throw Error('Duplicate tool record.');
        keys.add(id);
        return { key: entry.key, kind: entry.kind, tool: toolDefinition(entry.kind, entry.tool) };
    });
    return { database: resolve(value.database), tools };
}

export class ToolLibrary {
    constructor(
        private readonly call: LibraryCall,
        private readonly database?: string,
    ) {}
    async run(action: string, options: Record<string, NativeValue> = {}) {
        const native = nativeCommand('minicad.cam.library.' + action);
        if (!native) throw Error('Unknown library action.');
        const result = await this.call(
            nativeArgv(native, { ...options, json: true, ...(this.database ? { database: this.database } : {}) }),
        );
        if (!record(result) || result.status !== 'ok')
            throw Error(
                record(result) && typeof result.error === 'string' && result.error
                    ? result.error
                    : 'MiniCAD tool library action failed.',
            );
        return result;
    }
    async list() {
        return parseLibrary(await this.run('list'));
    }
    async save(kind: ToolKind, value: unknown, key?: string) {
        const tool = toolDefinition(kind, value);
        if (key !== undefined && !keyValid(key)) throw Error('Invalid record key.');
        return withRecipeFile(async (file) => {
            await writeNativeRecipe(file, tool);
            return this.run('save', { kind, file, ...(key ? { key } : {}) });
        });
    }
    async copy(entry: LibraryTool) {
        return this.run('copy', { kind: entry.kind, key: entry.key });
    }
    async delete(entry: LibraryTool) {
        return this.run('delete', { kind: entry.kind, key: entry.key });
    }
    async use(entry: LibraryTool, source: string, output: string, number?: number) {
        if (resolve(source) === resolve(output)) throw Error('Choose a separate output project.');
        return this.run('use', {
            kind: entry.kind,
            key: entry.key,
            source,
            output,
            ...(number === undefined ? {} : { number }),
        });
    }
}

// Stable against name/T/H/D changes; geometry or spindle-direction edits invalidate cutting data.
export function fingerprint(entry: LibraryTool) {
    const canonical = (value: Record<string, unknown>): Record<string, unknown> =>
        Object.fromEntries(
            Object.entries(value)
                // MiniCAD's project summary includes null for omitted optional milling fields.
                .filter(
                    ([key, v]) =>
                        !['name', 'number', 'h', 'd'].includes(key) &&
                        !(entry.kind === 'milling' && v == null && optionalMillingFields.includes(key)),
                )
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, v]) => [key, record(v) ? canonical(v) : v]),
        );
    return createHash('sha256')
        .update(JSON.stringify([entry.kind, canonical(entry.tool)]))
        .digest('hex');
}
