import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync, statSync } from 'node:fs';
import { record } from '../../core/model';
import { t } from '../../core/localization';
import { previewTrace, traceLanguage } from './previewTrace';

export interface TraceJob {
    destination: string;
    fallback: unknown;
    language?: string;
    exitCode: number | null;
}
const controllers = new Map([
    ['fanuc', 'FANUC'],
    ['sinumerik', 'SINUMERIK'],
    ['heidenhain', 'HEIDENHAIN'],
]);

function build({ destination, fallback, language, exitCode }: TraceJob) {
    let report: unknown = fallback;
    const info = statSync(destination, { throwIfNoEntry: false });
    if (info) {
        if (info.size > 256 * 1024 * 1024) throw Error(t('EGP returned a trajectory that is too large.'));
        try {
            report = JSON.parse(readFileSync(destination, 'utf8'));
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            throw Error(t('EGP did not return a valid JSON trace. See the CAD/CAM output.'));
        }
    }
    if (report === undefined) throw Error(t('EGP did not return a valid JSON trace. See the CAD/CAM output.'));
    const resolved = language ?? traceLanguage(report);
    if (!resolved && record(report) && Array.isArray(report.motions) && report.motions.length) {
        throw new Error(t('Choose Milling or Turning to display the machining plane.'));
    }
    const turning = resolved === 'fanuc_turn';
    const trace = previewTrace(report, turning);
    if (exitCode !== 0 && !trace.cutting.byteLength && !trace.rapid.byteLength && !trace.diagnostics.length) {
        throw new Error(t('EGP could not calculate the trajectory. See the CAD/CAM output.'));
    }
    const controller =
        record(report) && typeof report.source_dialect === 'string'
            ? controllers.get(report.source_dialect)
            : undefined;
    return {
        trace: {
            ...trace,
            complete: trace.complete && exitCode === 0,
            controller,
            language: resolved,
        },
    };
}
export type TraceResult = ReturnType<typeof build>;
if (parentPort) {
    const result = build(workerData);
    const { cutting, rapid, progress, lines, toolIndices, toolOrientations, motionValues } = result.trace;
    parentPort.postMessage(result, [
        cutting,
        rapid,
        progress,
        lines,
        toolIndices,
        ...(toolOrientations ? [toolOrientations] : []),
        motionValues,
    ]);
}
