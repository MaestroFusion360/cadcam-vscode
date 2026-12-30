import { RunResult, reportFromStdout, record } from '../core/model';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const limit = 64 * 1024;

// Count UTF-8 bytes, not UTF-16 code units; do not split a multibyte character.
function truncate(text: string) {
    const bytes = Buffer.from(text);
    if (bytes.length <= limit) {
        return text;
    }
    const markerLength = Buffer.byteLength(`\n[truncated ${bytes.length} bytes]\n`);
    let head = Math.floor((limit - markerLength) / 2);
    let tail = bytes.length - (limit - markerLength - head);
    while ((bytes[head] & 0xc0) === 0x80) {
        head--;
    }
    while ((bytes[tail] & 0xc0) === 0x80) {
        tail++;
    }
    return (
        bytes.subarray(0, head).toString('utf8') +
        `\n[truncated ${tail - head} bytes]\n` +
        bytes.subarray(tail).toString('utf8')
    );
}

const defaultReportDirectory = join(homedir(), '.cadcam', 'agent-reports');

function saveReport(serialized: string, report: unknown, reportDirectory: string) {
    mkdirSync(reportDirectory, { recursive: true, mode: 0o700 });
    const reportId = randomUUID();
    const file = join(reportDirectory, `${reportId}.json`);
    writeFileSync(file, serialized, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    const collections = Array.isArray(report)
        ? [{ path: '', count: report.length }]
        : record(report)
          ? Object.entries(report)
                .filter(([, value]) => Array.isArray(value))
                .map(([key, value]) => ({
                    path: '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'),
                    count: (value as unknown[]).length,
                }))
          : [];
    return {
        reportId,
        file,
        bytes: Buffer.byteLength(serialized),
        collections: collections.slice(0, 100),
        command: 'readReport',
    };
}

/** Read only generated report IDs, never arbitrary filesystem paths. JSON Pointer addresses nested fields. */
export function readAgentReport(parameters: Record<string, string> = {}, reportDirectory = defaultReportDirectory) {
    const { reportId, path: pointer = '', layer, type, handle, properties } = parameters;
    if (!reportId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(reportId))
        throw Error('Supply a generated reportId.');
    let value: unknown = JSON.parse(readFileSync(join(reportDirectory, `${reportId}.json`), 'utf8'));
    if (pointer && !pointer.startsWith('/')) throw Error('Use a JSON Pointer path, for example /contour_details.');
    for (const token of pointer ? pointer.slice(1).split('/') : []) {
        const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
        if ((!record(value) && !Array.isArray(value)) || !Object.hasOwn(value, key))
            throw Error('Report path not found.');
        value = (value as Record<string, unknown>)[key];
    }
    const fits = (item: unknown) => Buffer.byteLength(JSON.stringify(item)) <= limit - 1024;
    if (!Array.isArray(value)) {
        if (!fits(value)) throw Error('Property exceeds the page size. Select a more specific report path.');
        return { reportId, path: pointer, value };
    }
    const offset = Number(parameters.offset ?? 0),
        pageSize = Number(parameters.limit ?? 100);
    if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 500
    )
        throw Error('Invalid report offset or limit (1–500).');
    const matches = value.filter((row) => {
        if (!layer && !type && !handle) return true;
        if (!record(row)) return false;
        return (
            (!layer || row.layer === layer) &&
            (!type || (row.type ?? row.kind ?? row.dxftype) === type) &&
            (!handle ||
                String(row.handle ?? '').toUpperCase() === handle.toUpperCase() ||
                (Array.isArray(row.handles) &&
                    row.handles.some((item) => String(item).toUpperCase() === handle.toUpperCase())))
        );
    });
    const fields = properties
        ?.split(',')
        .map((field) => field.trim())
        .filter(Boolean);
    const items: unknown[] = [];
    for (const row of matches.slice(offset, offset + pageSize)) {
        const item =
            fields && record(row)
                ? Object.fromEntries(fields.filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]]))
                : row;
        if (!fits([...items, item])) {
            if (!items.length) throw Error('A report row exceeds the page size. Select properties or a specific path.');
            break;
        }
        items.push(item);
    }
    return {
        reportId,
        path: pointer,
        total: matches.length,
        offset,
        items,
        nextOffset: offset + items.length < matches.length ? offset + items.length : null,
    };
}

// Only the external representation is compacted. Output logging and internal
// reports are unchanged; paths are preserved verbatim in a bounded list.
export function forAgent(result: RunResult, reportDirectory = defaultReportDirectory) {
    return {
        ...result,
        files: result.files.slice(0, 100),
        ...(result.files.length > 100 ? { fileCount: result.files.length, filesTruncated: true } : {}),
        steps: result.steps.map(({ stdout, stderr, report, [reportFromStdout]: parsedStdout, ...step }) => {
            const serialized = report === undefined ? undefined : JSON.stringify(report);
            const compact =
                serialized === undefined || Buffer.byteLength(serialized) <= limit
                    ? report
                    : saveReport(serialized, report, reportDirectory);
            return {
                ...step,
                ...(!parsedStdout || step.exitCode !== 0 ? { stdout: truncate(stdout) } : {}),
                stderr: truncate(stderr),
                ...(report !== undefined ? { report: compact } : {}),
            };
        }),
    };
}
