import { RunResult, reportFromStdout } from './model';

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

// Only the external representation is compacted. Output logging and internal
// reports are unchanged; paths are preserved verbatim in a bounded list.
export function forAgent(result: RunResult) {
    return {
        ...result,
        files: result.files.slice(0, 100),
        ...(result.files.length > 100 ? { fileCount: result.files.length, filesTruncated: true } : {}),
        steps: result.steps.map(({ stdout, stderr, report, [reportFromStdout]: parsedStdout, ...step }) => {
            const serialized = report === undefined ? undefined : JSON.stringify(report);
            const compact = serialized === undefined ? undefined : truncate(serialized);
            return {
                ...step,
                ...(!parsedStdout || step.exitCode !== 0 ? { stdout: truncate(stdout) } : {}),
                stderr: truncate(stderr),
                ...(report !== undefined ? { report: serialized === compact ? report : compact } : {}),
            };
        }),
    };
}
