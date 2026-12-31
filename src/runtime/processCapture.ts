import { reportFromStdout } from '../core/model';
import { t } from '../core/localization';

// Limits are UTF-16 code units, matching the decoded child streams.
export class ProcessCapture {
    private structured?: boolean;
    private stdout = '';
    private stderr = '';

    constructor(
        private readonly diagnosticLimit = 32 * 1024 * 1024,
        private readonly reportLimit = 128 * 1024 * 1024,
    ) {}

    appendOutput(data: string) {
        if (this.structured === undefined) {
            const first = data.trimStart()[0];
            if (first) this.structured = first === '{' || first === '[';
        }
        const limit = this.structured ? this.reportLimit : this.diagnosticLimit;
        if (this.stdout.length <= limit) this.stdout += data.slice(0, limit + 1 - this.stdout.length);
    }

    appendError(data: string) {
        if (this.stderr.length <= this.diagnosticLimit)
            this.stderr += data.slice(0, this.diagnosticLimit + 1 - this.stderr.length);
    }

    private diagnostic(text: string, stream: 'stdout' | 'stderr') {
        return text.length <= this.diagnosticLimit
            ? text
            : text.slice(0, this.diagnosticLimit) + '\n[' + stream + ' capture truncated]\n';
    }

    result(cancelled: boolean) {
        let report: unknown;
        if (this.structured && this.stdout.length > this.reportLimit) {
            if (!cancelled) throw new Error(t('Native JSON exceeds the capture limit. Use a file output.'));
        } else if (this.structured) {
            try {
                report = JSON.parse(this.stdout.replace(/^\uFEFF/, ''));
            } catch {
                /* Preserve malformed output as diagnostics. */
            }
        }
        return {
            stdout: this.diagnostic(this.stdout, 'stdout'),
            stderr: this.diagnostic(this.stderr, 'stderr'),
            report,
            ...(report !== undefined && { [reportFromStdout]: true as const }),
        };
    }
}
