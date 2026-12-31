import { operations } from '../workflow/adapters';
import type { App } from '../core/model';
import { listNativeCommands, nativeCommand } from './nativeCommands';

export const byId = new Map(operations.map((operation) => [operation.id, operation]));
export const rawApps = new Map<string, App>([
    ['runMiniCadCommand', 'minicad'],
    ['runEgpCommand', 'egp'],
]);
export const engineeringResourceProviders = {
    'minicad-milling': { app: 'minicad', args: ['cam', 'library', 'list', '--kind', 'milling', '--json'] },
    'minicad-turning': { app: 'minicad', args: ['cam', 'library', 'list', '--kind', 'turning', '--json'] },
    'egp-milling': { app: 'egp', args: ['catalog', '--resource', 'milling', '--action', 'list'] },
    'egp-turning': { app: 'egp', args: ['catalog', '--resource', 'turning', '--action', 'list'] },
    'egp-kinematics': { app: 'egp', args: ['catalog', '--resource', 'kinematics', '--action', 'list'] },
    'egp-templates': { app: 'egp', args: ['catalog', '--resource', 'templates', '--action', 'list'] },
    'egp-generators': { app: 'egp', args: ['catalog', '--resource', 'generators', '--action', 'list'] },
} satisfies Record<string, { app: App; args: string[] }>;

export const nativeCommandIds = (['minicad', 'egp'] as const)
    .flatMap((app) => listNativeCommands(app).commands.map(({ id }) => id))
    .filter((id) => !id.startsWith('minicad.cam.library.'));

export const commandIds = [...byId.keys(), ...rawApps.keys(), 'runPreset'];

export function commandApplication(id: string): App | undefined {
    return byId.get(id)?.steps[0]?.app ?? rawApps.get(id) ?? nativeCommand(id)?.app;
}

// Folder commands (batch analysis/export) never take the active file as an input.
export function commandScope(id: string): 'folder' | undefined {
    return byId.get(id)?.inputs?.source?.kind === 'directory' ? 'folder' : undefined;
}

// Only restrict contextual commands. Commands that start a new document can
// still run with an unrelated editor open.
export function miniCadCommandFormats(id: string): string[] | undefined {
    if (commandApplication(id) !== 'minicad') return;
    if (id === 'inspect3DModel' || id === 'export3DModel') return ['json', 'step', 'stp', 'stl'];
    if (['postprocess', 'regenerateToolpath', 'calculateStockRemoval'].includes(id)) return ['dxf', 'cnc'];
    return byId.get(id)?.inputs?.source?.extensions;
}
