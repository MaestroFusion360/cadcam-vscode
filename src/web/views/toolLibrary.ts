import { existsSync } from 'node:fs';
import { databases, minicadSettings } from '../launchers';
import { ToolLibrary, fingerprint } from '../../technology/library';
import { isToolKind } from '../../technology/rules';
import { execute, rawJob } from '../../workflow/workflow';
import { root, managed } from '../configuration';
import { type Session } from '../sessions';
import { Uri, shim, loadOut } from '../vscodeShim';
type Entry = import('../../technology/library').LibraryTool;
function exampleTools(): Entry[] {
    return [
        {
            key: 'DEV-FLAT-10',
            kind: 'milling',
            tool: {
                number: 1,
                name: 'Dev flat mill',
                type: 'mill_flat',
                diameter: 10,
                h: 1,
                d: 1,
                tool_angle: 90,
                tip_diameter: 0,
                length: 40,
                flute_length: 20,
                body_length: 20,
                shank_diameter: 10,
                corner_radius: 0,
                taper_angle: 6,
                tip_angle: 118,
                thread_root_diameter: 8,
                thread_angle: 60,
                thread_tip_width: 0.1,
                spindle_direction: 'cw',
            },
        },
        {
            key: 'DEV-D6',
            kind: 'milling',
            tool: {
                number: 2,
                name: 'Dev drill',
                type: 'drill',
                diameter: 6,
                h: 2,
                d: 2,
                tool_angle: 90,
                tip_diameter: 0,
                length: 50,
                flute_length: 25,
                body_length: 25,
                shank_diameter: 6,
                corner_radius: 0,
                taper_angle: 6,
                tip_angle: 118,
                thread_root_diameter: 5,
                thread_angle: 60,
                thread_tip_width: 0.1,
                spindle_direction: 'cw',
            },
        },
        {
            key: 'DEV-TURN-OD',
            kind: 'turning',
            tool: {
                number: 3,
                name: 'Dev turning insert',
                spindle_direction: 'cw',
                insert: {
                    number: 3,
                    shape: 'diamond_80',
                    application: 'od',
                    nose_radius: 0.4,
                    insert_length: 12,
                    groove_width: 3,
                    orientation: 3,
                    drill_diameter: 10,
                },
            },
        },
    ];
}
const devTools = managed ? [] : exampleTools();
function library() {
    const file = databases?.library;
    if (!file) throw Error(databases?.libraryError || 'Missing MiniCAD tool database path.');
    const settings = minicadSettings();
    return new ToolLibrary(async (args) => {
        if (file !== databases?.library) throw Error('Library changed. Reload this page.');
        if (!existsSync(file)) throw Error('Missing MiniCAD tool database: ' + file);
        const result = await execute([rawJob('minicad', args, settings)], settings, {
            signal: new AbortController().signal,
            log: () => {},
        });
        if (result.status !== 'ok') throw Error(result.error || 'MiniCAD tool library unavailable.');
        return result.steps[0]?.report;
    }, file);
}
export async function traceTools() {
    return managed ? (await library().list()).tools : devTools;
}

let counter = 10;
export async function createToolLibrary(sessionState: Session) {
    const { openToolLibrary } = loadOut('technology/libraryPanel.js');
    const initial = databases?.library;
    const realState = async () => {
        if (initial !== databases?.library) throw Error('Library changed. Reload this page.');
        const snapshot = await library().list();
        return { ...snapshot, tools: snapshot.tools.map((entry) => ({ ...entry, fingerprint: fingerprint(entry) })) };
    };
    const realEdit = async (request: Record<string, unknown>) => {
        const snapshot = await realState();
        if (request.action === 'refresh') return snapshot;
        const lib = library();
        let focus;
        if (request.action === 'new' && isToolKind(request.kind)) {
            const saved = await lib.save(request.kind, request.tool);
            focus = { kind: request.kind, key: saved.key };
        } else {
            if (request.action === 'import' || request.action === 'export')
                throw Error('Use VS Code for file import and export.');
            const entry = snapshot.tools.find((e) => e.kind === request.kind && e.key === request.key);
            if (!entry || entry.fingerprint !== request.fingerprint)
                throw Error('Tool geometry changed. Refresh before editing.');
            if (request.action === 'save') {
                await lib.save(entry.kind, request.tool, entry.key);
                focus = { kind: entry.kind, key: entry.key };
            } else if (request.action === 'copy') focus = { kind: entry.kind, key: (await lib.copy(entry)).key };
            else if (request.action === 'delete') await lib.delete(entry);
            else throw Error('Unknown library action.');
        }
        return { ...(await realState()), focus };
    };
    const entries = devTools;
    const state = () => ({
        status: 'ok',
        database: 'dev-web (in-memory)',
        tools: entries.map((entry) => ({ ...entry, fingerprint: fingerprint(entry) })),
    });
    const edit = async (request: Entry & { action: string }) => {
        if (request.action === 'new') {
            const key = 'DEV-' + ++counter;
            entries.push({ key, kind: request.kind, tool: structuredClone(request.tool) });
            return { ...state(), focus: { kind: request.kind, key } };
        }
        if (request.action === 'save' || request.action === 'copy' || request.action === 'delete') {
            const index = entries.findIndex((entry) => entry.kind === request.kind && entry.key === request.key);
            if (index < 0) throw Error('Unknown tool');
            if (request.action === 'delete') {
                entries.splice(index, 1);
                return state();
            }
            if (request.action === 'save') {
                entries[index].tool = structuredClone(request.tool);
                return { ...state(), focus: { kind: request.kind, key: request.key } };
            }
            const key = 'DEV-' + ++counter;
            entries.push({ key, kind: request.kind, tool: structuredClone(entries[index].tool) });
            return { ...state(), focus: { kind: request.kind, key } };
        }
        return state();
    };
    shim.__pendingSession = sessionState;
    const panel = await openToolLibrary(
        { extensionUri: Uri.file(root), subscriptions: [] },
        managed ? realState : state,
        managed ? realEdit : edit,
        () => {},
    );
    shim.__pendingSession = undefined;
    sessionState.panel = panel;
    return panel.webview.html;
}
