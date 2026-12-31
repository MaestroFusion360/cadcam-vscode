import { ProcessCapture } from './processCapture';
import { ChildProcess, spawn } from 'node:child_process';
import { t } from '../core/localization';
import { Launcher, ProcessResult } from '../core/model';

// Track computational CLI runs, not independently launched desktop applications.
const running = new Set<() => void>();

export function stopRunningProcesses() {
    for (const cancel of running) cancel();
}

export interface RunContext {
    signal: AbortSignal;
    log: (text: string) => void;
}

export function checkCancelled(signal: AbortSignal) {
    if (signal.aborted) {
        throw new Error(t('Operation cancelled.'));
    }
}

export function trackComputation(cancel: () => void) {
    running.add(cancel);
    return () => running.delete(cancel);
}

export function stopProcess(child: ChildProcess): NodeJS.Timeout | undefined {
    const pid = child.pid;
    if (!pid) {
        return;
    }
    if (process.platform === 'win32') {
        // The parent may already have exited while its children still hold the
        // console handles; taskkill is still the only tree-wide primitive here.
        const kill = spawn('taskkill.exe', ['/pid', String(pid), '/t', '/f'], {
            windowsHide: true,
            stdio: 'ignore',
        });
        kill.on('error', () => child.kill());
        kill.on('exit', (code) => {
            if (code === 0) return;
            child.kill();
            if (child.exitCode === null && child.signalCode === null) return;
            // Windows keeps the original ParentProcessId after the parent exits.
            // Walk that relation once more so orphaned grandchildren do not survive.
            const script = [
                `$root = ${pid}`,
                '$all = Get-CimInstance Win32_Process',
                '$ids = New-Object System.Collections.Generic.List[int]',
                'function Add-Children($parent) {',
                '  foreach ($process in $all | Where-Object ParentProcessId -eq $parent) {',
                '    Add-Children $process.ProcessId',
                '    $ids.Add($process.ProcessId)',
                '  }',
                '}',
                'Add-Children $root',
                '$ids | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }',
            ].join('; ');
            spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
                windowsHide: true,
                stdio: 'ignore',
            }).on('error', () => undefined);
        });
        return;
    }
    try {
        process.kill(-pid, 'SIGTERM');
    } catch {
        child.kill('SIGTERM');
    }
    return setTimeout(() => {
        try {
            process.kill(-pid, 'SIGKILL');
        } catch {
            child.kill('SIGKILL');
        }
    }, 1500).unref();
}

export async function runProcess(
    launcher: Launcher,
    args: string[],
    cwd: string,
    context: RunContext,
    finishOnSuccessfulExit = false,
): Promise<ProcessResult> {
    checkCancelled(context.signal);
    const argv = [...(launcher.args ?? []), ...args];
    const workdir = launcher.cwd ?? cwd;
    context.log(`\n> ${JSON.stringify([launcher.path, ...argv])}\n  cwd: ${workdir}\n`);
    const child = spawn(launcher.path, argv, {
        cwd: workdir,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env,
            PYTHONIOENCODING: 'utf-8',
            PYTHONDONTWRITEBYTECODE: '1',
        },
    });

    return new Promise((resolve, reject) => {
        const capture = new ProcessCapture();
        let killTimer: NodeJS.Timeout | undefined;
        let finished = false;
        child.stdout.setEncoding('utf8').on('data', (data: string) => {
            context.log(data);
            capture.appendOutput(data);
        });
        child.stderr.setEncoding('utf8').on('data', (data: string) => {
            context.log(`[stderr] ${data}`);
            capture.appendError(data);
        });
        let stopping = false;
        const cancel = () => {
            if (stopping) return;
            stopping = true;
            killTimer = stopProcess(child);
        };
        const untrack = trackComputation(cancel);
        const cleanup = () => {
            untrack();
            // A cancelled launcher may close its pipes before a descendant exits.
            // Keep the process-group escalation alive after cancellation.
            if (!stopping) clearTimeout(killTimer);
            context.signal.removeEventListener('abort', cancel);
        };
        child.once('error', (error) => {
            if (finished) return;
            finished = true;
            cleanup();
            reject(
                new Error(t('Could not run {0} in {1}: {2}', launcher.path, workdir, error.message), { cause: error }),
            );
        });
        const finish = (exitCode: number | null, signal: NodeJS.Signals | null) => {
            if (finished) {
                return;
            }
            finished = true;
            cleanup();
            context.log(`\n[${context.signal.aborted ? 'cancelled' : (signal ?? `exit ${exitCode}`)}]\n`);
            try {
                resolve({ exitCode, signal, ...capture.result(context.signal.aborted) });
            } catch (error) {
                reject(error);
            }
        };
        child.once('close', finish);
        if (finishOnSuccessfulExit) {
            child.once('exit', (exitCode, signal) => {
                if (exitCode !== 0) {
                    return;
                }
                // A packaged EGP GUI can inherit the CLI pipes and outlive its launcher.
                setImmediate(() => {
                    if (finished) {
                        return;
                    }
                    finish(exitCode, signal);
                    child.stdout.destroy();
                    child.stderr.destroy();
                });
            });
        }
        context.signal.addEventListener('abort', cancel, { once: true });
        if (context.signal.aborted) {
            cancel();
        }
    });
}

export async function launchProgram(
    launcher: Launcher,
    args: string[],
    cwd: string,
    context?: RunContext,
): Promise<ProcessResult> {
    const argv = [...(launcher.args ?? []), ...args];
    const workdir = launcher.cwd ?? cwd;
    if (context) {
        checkCancelled(context.signal);
        context.log(`\n> ${JSON.stringify([launcher.path, ...argv])}\n  cwd: ${workdir}\n`);
    }
    return new Promise((resolve, reject) => {
        const child = spawn(launcher.path, argv, {
            cwd: workdir,
            shell: false,
            detached: true,
            stdio: 'ignore',
        });
        child.once('error', (error) => {
            reject(
                new Error(t('Could not run {0} in {1}: {2}', launcher.path, workdir, error.message), { cause: error }),
            );
        });
        child.once('spawn', () => {
            child.unref();
            resolve({ exitCode: null, signal: null, stdout: '', stderr: '' });
        });
    });
}
