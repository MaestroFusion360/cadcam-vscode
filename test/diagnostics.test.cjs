const { test } = require('node:test');
const assert = require('node:assert/strict');
const { monitor, excerpt, summary } = require('../out/runtime/diagnostics');
const { RunHistory } = require('../out/workflow/runHistory');
test('diagnostics: quiet success and pre-cancelled jobs', () => {
    const events = [];
    monitor((e) => events.push(e), 'scene')();
    monitor((e) => events.push(e), 'trace', AbortSignal.abort())(Error('cancelled'));
    assert.deepEqual(events, []);
});
test('diagnostics: slow failure is correlated and only reported once', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const events = [];
    const finish = monitor((e) => events.push(e), 'CAM');
    t.mock.timers.tick(2999);
    assert.equal(events.length, 0);
    t.mock.timers.tick(1);
    finish(Error('timeout'));
    finish();
    assert.deepEqual(
        events.map((e) => e.state),
        ['running', 'error'],
    );
    assert.equal(events[0].id, events[1].id);
    assert.equal(events[1].detail, 'timeout');
});
test('diagnostics: concurrent cancellation only clears its own progress', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const events = [];
    const controller = new AbortController();
    const send = (e) => events.push(e);
    const first = monitor(send, 'trace', controller.signal);
    const second = monitor(send, 'CAM');
    t.mock.timers.tick(4000);
    controller.abort();
    first(Error('cancelled'));
    second();
    assert.deepEqual(
        events.map((e) => e.state),
        ['running', 'running', 'done', 'done'],
    );
    assert.equal(events[2].id, events[0].id);
    assert.equal(events[3].id, events[1].id);
});
test('diagnostics: closed panels cannot break a job', () => {
    assert.doesNotThrow(() =>
        monitor(() => {
            throw Error('disposed');
        }, 'CAM')(Error('bad input')),
    );
});
test('diagnostics: bounded stderr, no raw argv or stdout in history summary', async () => {
    const step = {
        app: 'egp',
        args: ['trace', '/private/file.nc'],
        stderr: 'x'.repeat(5000) + ' token=secret',
        stdout: 'private',
        exitCode: 2,
        durationMs: 3000,
    };
    const history = new RunHistory({ get: () => [], update: async () => {} });
    await history.record('trace', '.', {
        status: 'error',
        error: 'failed',
        durationMs: 3100,
        files: [],
        steps: [step],
    });
    const [entry] = history.entries;
    assert.equal(entry.durationMs, 3100);
    assert.match(entry.steps[0], /egp trace 3000 ms exit 2/);
    assert.ok(entry.stderr.length <= 1501);
    assert.doesNotMatch(JSON.stringify(entry), /private|secret/);
    assert.equal(excerpt('Authorization: Bearer abc'), 'Authorization: ***');
});
test('diagnostics: signal and failed job survive a multi-step run', () => {
    assert.deepEqual(
        summary({
            steps: [{ app: 'minicad', args: ['cam'], signal: 'SIGTERM' }],
            failedJob: '2/3 minicad cam generate',
        }),
        ['minicad cam SIGTERM', '2/3 minicad cam generate'],
    );
});
