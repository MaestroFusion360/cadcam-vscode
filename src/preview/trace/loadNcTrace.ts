import { excerpt } from '../../runtime/diagnostics';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import { checkCancelled, runProcess, RunContext } from '../../runtime/processRunner';
import type { TraceJob, TraceResult } from './traceWorker';
import { oneShotWorker } from '../../runtime/oneShotWorker';
import * as path from 'node:path';
import { resolveEgpLanguage } from '../../egp/egp';
import { message, record, Settings } from '../../core/model';
import { t } from '../../core/localization';
import type { PreviewLanguage } from '../editor/previewLaunch';

export async function loadNcTrace(
    file: string,
    settings: Settings,
    language: PreviewLanguage,
    context: RunContext,
    { arcType, buffer, kinematics }: { arcType?: unknown; buffer?: string; kinematics?: string },
) {
    const temporary = await mkdtemp(path.join(os.tmpdir(), 'cadcam-preview-'));
    try {
        const destination = path.join(temporary, 'trace.json');
        const launcher = settings.launchers.egp;
        const cwd = settings.workingDirectory;
        const input = buffer === undefined ? file : path.join(temporary, 'source' + path.extname(file));
        if (buffer !== undefined) await writeFile(input, buffer);
        const traceArgs = ['trace', input, '-o', destination];
        if (typeof arcType === 'string' && ['auto', 'ijk-relative', 'ijk-absolute', 'radius'].includes(arcType))
            traceArgs.push('--source-arc-type', arcType);
        if (kinematics) traceArgs.push('--kinematics', kinematics);
        const args =
            language === 'auto'
                ? await resolveEgpLanguage(traceArgs, launcher.cwd ?? cwd)
                : [...traceArgs, '--lang', language];
        const step = await runProcess(launcher, args, cwd, context).catch((error: unknown) => {
            if (error instanceof Error && record(error.cause) && error.cause.code === 'ENOENT') {
                context.log(`${error.message}\n`);
                throw new Error(t('Easy G-Code Plot CLI was not found. Configure its path in CAD/CAM settings.'));
            }
            throw error;
        });
        checkCancelled(context.signal);

        const explicit = args.indexOf('--lang');
        const job: TraceJob = {
            destination,
            fallback: step.report,
            language: explicit >= 0 ? args[explicit + 1] : undefined,
            exitCode: step.exitCode,
        };
        const result = await oneShotWorker<TraceResult>(
            path.join(__dirname, 'traceWorker.js'),
            { workerData: job, resourceLimits: { maxOldGenerationSizeMb: 512 } },
            120000,
            { timeout: t('EGP trace processing timed out.'), exit: t('EGP trace processing stopped unexpectedly.') },
            context.signal,
        ).catch((error: unknown) => {
            checkCancelled(context.signal);
            const stage = step.exitCode === 0 ? t('Trace processing') : 'EGP CLI';
            throw new Error(
                [
                    stage + ' · ' + (step.signal ?? 'exit ' + step.exitCode),
                    t(message(error)),
                    excerpt(step.stderr.trim()),
                ]
                    .filter(Boolean)
                    .join('\n'),
                { cause: error },
            );
        });
        result.trace.diagnostics = result.trace.diagnosticEntries.map(({ line, message }) =>
            line ? t('Line {0}: {1}', String(line), message) : message,
        );
        return result;
    } finally {
        await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
    }
}
