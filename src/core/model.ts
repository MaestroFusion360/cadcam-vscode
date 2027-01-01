export type App = 'minicad' | 'egp';
export type PathKind = 'file' | 'directory';

export interface PathField {
    label: string;
    path?: string;
    kind?: PathKind;
    extensions?: string[];
    optional?: boolean;
}

export interface Parameter {
    label: string;
    default?: string;
    choices?: string[];
    optional?: boolean;
    prompt?: boolean;
}

export type Argument = string | { when: string; values: string[]; equals?: string };

export interface Step {
    app: App;
    command: string[];
    args?: Argument[];
    inputs?: string[];
    cwd?: string;
    report?: string;
    bundle?: { source: string; program: string; manifest: string };
}

export interface Preset {
    id: string;
    name: string;
    description?: string;
    cwd?: string;
    inputs?: Record<string, PathField>;
    outputs?: Record<string, PathField>;
    parameters?: Record<string, Parameter>;
    steps: Step[];
}

export interface RunOptions {
    inputs?: Record<string, string>;
    outputs?: Record<string, string>;
    parameters?: Record<string, string>;
    cwd?: string;
    outputDirectory?: string;
    workspaceFolder?: string;
    interactive?: boolean;
}

export interface Launcher {
    path: string;
    args?: string[];
    cwd?: string;
}

export interface Settings {
    workspaceFolder: string;
    workingDirectory: string;
    outputDirectory: string;
    presetsPath: string;
    launchers: Record<App, Launcher>;
    gui: Partial<Record<App, Launcher>>;
    allowedRoots?: readonly string[];
}

export const reportFromStdout = Symbol('reportFromStdout');

export interface ProcessResult {
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    stdout: string;
    stderr: string;
    report?: unknown;
    [reportFromStdout]?: true;
}

export interface StepResult extends ProcessResult {
    durationMs?: number;
    app: App;
    args: string[];
    simulation?:
        | { status: 'submitted'; completion: 'unreported' }
        | {
              status: 'completed' | 'incomplete';
              completion: 'complete' | 'incomplete';
              verdict: 'passed' | 'failed' | 'inconclusive';
              diagnosticCount: number;
              collisions: 'clear' | 'detected' | 'not_checked';
              stock: 'computed' | 'not_checked';
              remainingVolumeMm3?: number;
          };
}

export interface RunResult {
    durationMs?: number;
    failedJob?: string;
    status: 'ok' | 'error' | 'cancelled';
    steps: StepResult[];
    files: string[];
    /** Geometry generated directly in the editable drawing editor. */
    drawing?: Record<string, unknown>;
    /** Page returned by readReport, which runs without a native step. */
    report?: ReturnType<typeof import('../workflow/agentResult').readAgentReport>;
    warnings?: string[];
    runDirectory?: string;
    error?: string;
}

export function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function strings(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
