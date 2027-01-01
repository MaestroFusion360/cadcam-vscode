import { randomUUID } from 'node:crypto';
import { t } from '../core/localization';
import { message, type RunResult } from '../core/model';

export function excerpt(value: string) {
    const clean = value.replace(
        /(authorization[=: ]+|bearer\s+|(?:password|token|api[_-]?key)[=: ]+)(?:Bearer\s+)?[^\s,;]+/gi,
        '$1***',
    );
    return clean.length > 1500 ? '…' + clean.slice(-1500) : clean;
}
export function summary(result: RunResult) {
    const steps = result.steps.slice(-12).map((step) => {
        const name = step.args[0] ?? '';
        const command = /^[a-z][a-z0-9-]*$/i.test(name) ? name : '';
        return [
            step.app,
            command,
            step.durationMs === undefined ? '' : step.durationMs + ' ms',
            step.signal ?? (step.exitCode === null ? '' : 'exit ' + step.exitCode),
        ]
            .filter(Boolean)
            .join(' ');
    });
    if (result.failedJob) steps.push(excerpt(result.failedJob));
    return steps;
}

// One lifetime per request. Reporting must never change the result of a command.
export function monitor(send: (event: unknown) => unknown, operation: string, signal?: AbortSignal) {
    const id = randomUUID();
    const start = performance.now();
    let pending = false;
    let done = false;
    function emit(state: string, detail?: string) {
        try {
            void Promise.resolve(
                send({
                    type: 'operationDiagnostic',
                    id,
                    operation,
                    state,
                    detail,
                    elapsed: Math.round(performance.now() - start),
                    labels: {
                        details: t('Show details'),
                        copy: t('Copy diagnostics'),
                        close: t('Dismiss'),
                        copied: t('Copied'),
                        running: t('Running…'),
                    },
                }),
            ).catch(() => undefined);
        } catch {
            /* Panel was disposed. */
        }
    }
    const timer = setTimeout(() => {
        pending = true;
        emit('running');
    }, 3000);
    function finish(error?: unknown) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (error !== undefined && !signal?.aborted) emit('error', excerpt(message(error)));
        else if (pending) emit('done');
    }
    function cancel() {
        finish();
    }
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    return finish;
}
