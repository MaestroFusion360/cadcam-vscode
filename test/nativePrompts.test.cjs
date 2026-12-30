const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { promptNativeCommand } = require('../out/commands/nativePrompts');
const { nativeCommand, nativeArgv, listNativeCommands } = require('../out/commands/nativeCommands');
const { operations } = require('../out/workflow/adapters');

function host(events, overrides = {}) {
    return {
        async input(field) {
            events.push(['input', field]);
            return path.resolve('part.cnc');
        },
        async output(field, suggested) {
            events.push(['output', field, suggested]);
            return suggested;
        },
        async select(fields) {
            events.push(['optional', fields]);
            return [];
        },
        async value(argument) {
            events.push(['value', argument.name]);
            return argument.choices?.[0] ?? '1';
        },
        ...overrides,
    };
}

test('Excel export selects a project and an XLSX destination without JSON entry', async () => {
    const events = [];
    const command = nativeCommand('minicad.cam.export-excel');
    const request = await promptNativeCommand(command, host(events), path.resolve('results'));
    assert.deepEqual(
        events.map(([type]) => type),
        ['input', 'output'],
    );
    assert.deepEqual(events[0][1].extensions, ['cnc', 'dxf']);
    assert.deepEqual(events[1][1].extensions, ['xlsx']);
    assert.equal(request.options.source, path.resolve('part.cnc'));
    assert.equal(request.options.output, path.resolve('results', 'output.xlsx'));
    assert.equal(request.options.json, true);
    const argv = nativeArgv(command, request.options);
    assert.ok(argv.includes('--output=' + request.options.output));
    assert.equal(argv.at(-1), request.options.source);
});

test('cancelling any Excel export dialog stops the invocation', async () => {
    for (const method of ['input', 'output']) {
        const events = [];
        const result = await promptNativeCommand(
            nativeCommand('minicad.cam.export-excel'),
            host(events, { [method]: async () => undefined }),
            path.resolve('results'),
        );
        assert.equal(result, undefined, method);
    }
});

test('all additional sidebar commands collect every required argument', async () => {
    const covered = new Set(
        operations.flatMap((operation) => operation.steps.map((step) => `${step.app}.${step.command.join('.')}`)),
    );
    for (const app of ['minicad', 'egp']) {
        for (const { id } of listNativeCommands(app).commands) {
            if (covered.has(id)) continue;
            const command = nativeCommand(id);
            const result = await promptNativeCommand(command, host([]), path.resolve('results'));
            for (const argument of command.arguments.filter(({ required }) => required)) {
                assert.notEqual(result.options[argument.name], undefined, `${id}: ${argument.name}`);
            }
            assert.ok(nativeArgv(command, result.options).length);
        }
    }
});

test('ordered operation IDs are passed to MiniCAD without an extra parameters screen', async () => {
    const command = nativeCommand('minicad.cam.reorder');
    const events = [];
    const request = await promptNativeCommand(
        command,
        host(events, {
            async value(argument) {
                return argument.name === 'operations' ? ['OP3', 'OP1', 'OP2'] : 4;
            },
        }),
        path.resolve('results'),
    );
    const argv = nativeArgv(command, request.options);
    const index = argv.indexOf('--operations');
    assert.deepEqual(argv.slice(index + 1, index + 4), ['OP3', 'OP1', 'OP2']);
    assert.equal(
        events.some(([type]) => type === 'optional'),
        false,
    );
    assert.equal(request.options.overwrite, undefined);
    assert.equal(request.options.units, undefined);
});

test('tool library export uses a save dialog for its positional file', async () => {
    const events = [];
    await promptNativeCommand(nativeCommand('minicad.cam.library.export'), host(events), path.resolve('results'));
    assert.equal(events[0][0], 'output');
    assert.deepEqual(events[0][1].extensions, ['json']);
});
