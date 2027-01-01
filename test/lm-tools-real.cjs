// Real Extension Host verification of every CAD/CAM Language Model Tool.
// Requires a built extension (npm run compile), a VS Code executable, and the
// real MiniCAD and EGP CLIs through CADCAM_REAL_MINICAD / CADCAM_REAL_EGP.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vscode = require('vscode');
const { drawingPdf } = require('./pdfFixture.cjs');

const extensionId = 'MaestroFusion360.cadcam-vscode';
const approx = (actual, expected, tolerance = 1e-6) => {
    assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
};

function debugClient(panel) {
    let sequence = 0;
    const pending = new Map();
    const subscription = panel.webview.onDidReceiveMessage((message) => {
        if (!message || message.type !== 'debug-response' || typeof message.id !== 'number') return;
        const request = pending.get(message.id);
        if (!request) return;
        pending.delete(message.id);
        clearTimeout(request.timer);
        if (typeof message.error === 'string') request.reject(new Error(message.error));
        else request.resolve(message.state);
    });
    return {
        request(action, fields = {}, timeout = 3000) {
            return new Promise((resolve, reject) => {
                const id = ++sequence;
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error('Drawing Editor debug request timed out: ' + action));
                }, timeout);
                pending.set(id, { resolve, reject, timer });
                void Promise.resolve(panel.webview.postMessage({ type: 'debug-request', id, action, ...fields })).catch(
                    (error) => {
                        const request = pending.get(id);
                        if (!request) return;
                        pending.delete(id);
                        clearTimeout(timer);
                        request.reject(error);
                    },
                );
            });
        },
        dispose() {
            subscription.dispose();
            for (const request of pending.values()) {
                clearTimeout(request.timer);
                request.reject(new Error('Drawing Editor debug client disposed.'));
            }
            pending.clear();
        },
    };
}

async function waitForSnapshot(panel, predicate, timeout = 15000) {
    const debug = debugClient(panel);
    try {
        const deadline = Date.now() + timeout;
        let last;
        while (Date.now() < deadline) {
            try {
                last = await debug.request('snapshot', {}, 2000);
                if (!predicate || predicate(last)) return last;
            } catch {
                // The webview can be between document loads.
            }
            await delay(80);
        }
        throw new Error('Drawing Editor snapshot did not settle: ' + JSON.stringify(last)?.slice(0, 1200));
    } finally {
        debug.dispose();
    }
}

exports.run = async function () {
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const logFile = path.join(workspace, 'lm-verify.jsonl');
    const log = async (value) => fs.appendFile(logFile, JSON.stringify(value) + '\n');
    const started = Date.now();
    const extension = vscode.extensions.getExtension(extensionId);
    assert.ok(extension);
    const { recipeWebviewPanels } = require('../out/recipeEditor/webview');
    let mcp;
    let codex;
    let listener;
    const events = [];
    const throughMcp = process.env.CADCAM_TEST_MCP === '1';

    async function invoke(name, input) {
        const startedAt = Date.now();
        await log({ event: 'invoke', tool: name, input });
        if (mcp) {
            const response = await (codex ?? mcp).callTool({ name, arguments: input }, undefined, { timeout: 300000 });
            await log({ event: codex ? 'codex' : 'mcp', tool: name, isError: response.isError });
            assert.ok(!response.isError, JSON.stringify(response.content).slice(0, 1200));
            const value = JSON.parse(response.content[0].text);
            await log({ event: 'result', tool: name, durationMs: Date.now() - startedAt, value });
            return value;
        }
        const result = await vscode.lm.invokeTool(name, { input, toolInvocationToken: undefined });
        const text = result.content
            .filter((part) => part instanceof vscode.LanguageModelTextPart)
            .map((part) => part.value)
            .join('');
        const value = JSON.parse(text);
        await log({ event: 'result', tool: name, durationMs: Date.now() - startedAt, value });
        return value;
    }

    async function drawingSnapshot(panel, predicate) {
        return waitForSnapshot(panel, (state) => state?.loaded === true && predicate?.(state));
    }

    try {
        await extension.activate();
        assert.equal(vscode.workspace.isTrusted, true);
        // LM tools now rely on VS Code's documented confirmationMessages flow.
        // Direct invokeTool() calls in tests use VS Code's auto-approval setting
        // instead of stubbing the removed extension-specific modal dialog.
        await vscode.commands.executeCommand('setContext', 'vscode.chat.tools.global.autoApprove.testMode', true);
        await vscode.workspace
            .getConfiguration('chat')
            .update('tools.global.autoApprove', true, vscode.ConfigurationTarget.Global);
        const config = vscode.workspace.getConfiguration('cadcam');
        await config.update('minicad.cliPath', process.env.CADCAM_REAL_MINICAD, vscode.ConfigurationTarget.Workspace);
        await config.update('egp.cliPath', process.env.CADCAM_REAL_EGP, vscode.ConfigurationTarget.Workspace);
        await config.update('minicad.guiPath', undefined, vscode.ConfigurationTarget.Workspace);
        await config.update('egp.guiPath', undefined, vscode.ConfigurationTarget.Workspace);

        const database = path.join(workspace, 'lm-library.sqlite3');
        await config.update('toolLibrary.database', database, vscode.ConfigurationTarget.Global);
        const packageTools = extension.packageJSON.contributes.languageModelTools;
        assert.equal(packageTools.length, 23);
        assert.equal(extension.packageJSON.contributes.languageModelToolSets, undefined);
        const registered = vscode.lm.tools.filter((tool) => tool.name.startsWith('cadcam_'));
        assert.deepEqual(
            registered.map(({ name }) => name),
            packageTools.map(({ name }) => name),
        );
        await log({
            event: 'registration',
            registered: registered.map(({ name, tags, description }) => ({
                name,
                tags: [...tags],
                descriptionLength: description.length,
            })),
            promptReferences: packageTools.map(({ name, toolReferenceName, canBeReferencedInPrompt }) => ({
                name,
                toolReferenceName,
                canBeReferencedInPrompt,
            })),
            models: (await vscode.lm.selectChatModels()).map(({ id, vendor, name }) => ({ id, vendor, name })),
        });

        if (throughMcp) {
            const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
            const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
            const { listen } = require('../out/mcp.bundle.js');
            listener = await listen(extension, 0, (message) => events.push(message));
            const url = new URL(listener.url);
            assert.equal((await fetch(url, { headers: { Origin: 'https://example.org' } })).status, 403);
            mcp = new Client({ name: 'cadcam-real', version: '1' });
            await mcp.connect(new StreamableHTTPClientTransport(url));
            const { tools } = await mcp.listTools();
            const contract = (items) =>
                JSON.parse(
                    JSON.stringify(
                        items.map(({ name, inputSchema }) => ({ name, inputSchema })),
                        (key, value) => (key === 'description' && typeof value === 'string' ? undefined : value),
                    ),
                );
            assert.deepEqual(contract(tools), contract(registered));
            assert.ok(tools.every((tool) => tool.description?.trim()));
            assert.ok(JSON.stringify(tools).length < 23000, 'MCP catalog exceeded its size budget');
            await log({ event: 'discovery', count: tools.length, port: listener.port });
            const { resources } = await mcp.listResources();
            assert.deepEqual(resources.map(({ uri }) => uri).sort(), [
                'cadcam://examples',
                'cadcam://guide',
                'cadcam://instructions',
            ]);
            const guideResource = await mcp.readResource({ uri: 'cadcam://guide' });
            assert.match(guideResource.contents[0].text, /bounding box of the finished part/);
            assert.match(guideResource.contents[0].text, /itnc530/);
            const examplesResource = await mcp.readResource({ uri: 'cadcam://examples' });
            assert.match(examplesResource.contents[0].text, /cadcam_postprocess/);
            await log({ event: 'resources', uris: resources.map(({ uri }) => uri) });
            if (process.env.CADCAM_CODEX_EXE) {
                codex = await require('./codexAppServer.cjs').connect(
                    process.env.CADCAM_CODEX_EXE,
                    workspace,
                    listener.url,
                );
                assert.deepEqual(Object.keys(codex.tools).sort(), tools.map((t) => t.name).sort());
                for (const tool of tools) {
                    assert.deepEqual(codex.tools[tool.name].inputSchema, tool.inputSchema);
                    assert.equal(codex.tools[tool.name].description, tool.description);
                }
                await log({ event: 'codex-discovery', count: tools.length });
            }
            const bad = await mcp.callTool({ name: 'cadcam_get_template', arguments: { id: 123 } });
            assert.equal(bad.isError, true);
            const unknown = await mcp.callTool({ name: 'unregistered_tool', arguments: {} });
            assert.equal(unknown.isError, true);
            const missing = await mcp.callTool({
                name: 'cadcam_inspect_pdf',
                arguments: { file: 'missing.pdf', page: 1 },
            });
            assert.equal(missing.isError, true);
            const pair = await Promise.all(
                [1, 2].map(() => mcp.callTool({ name: 'cadcam_list_templates', arguments: { category: 'scene' } })),
            );
            assert.ok(!pair[0].isError);
            assert.deepEqual(pair[0], pair[1]);
        }
        // ---------------------------------------------------------------- catalog
        let result = await invoke('cadcam_list_commands', { query: 'CAM' });
        assert.ok(Array.isArray(result.commands));
        assert.ok(result.commands.some(({ id }) => id === 'generateCamOperations'));
        assert.ok(result.commands.some(({ id }) => id === 'postprocess'));
        assert.ok(result.commands.some(({ id }) => id === 'minicad.cam.postprocess'));
        await log({ event: 'check', name: 'list_commands query CAM', count: result.commands.length });

        result = await invoke('cadcam_list_commands', { workflow: 'drawing-cam' });
        assert.deepEqual(
            result.commands.map(({ id }) => id),
            ['minicad.inspect', 'generateCamOperations', 'postprocess'],
        );
        assert.ok(result.formats?.camRecipe?.root);
        assert.ok(result.requests?.length === 3);

        result = await invoke('cadcam_list_commands', {
            commandIds: [
                'createDrawing',
                'create3DModel',
                'generateCamOperations',
                'postprocess',
                'analyzeGCode',
                'minicad.inspect',
            ],
            recipeFormat: 'camRecipe',
        });
        assert.equal(result.commands.length, 6);
        assert.ok(result.commands.every(({ id }) => typeof id === 'string'));
        await log({ event: 'check', name: 'exact command schemas', ids: result.commands.map(({ id }) => id) });

        // ------------------------------------------------ live drawing 1: square + H7
        const squareBefore = new Set(recipeWebviewPanels());
        result = await invoke('cadcam_create_drawing', {
            actions: [
                { op: 'layer', name: 'OUTLINE', color: 7 },
                { op: 'rectangle', start: [0, 0], end: [100, 100], layer: 'OUTLINE' },
                { op: 'circle', center: [50, 50], radius: 25, layer: 'OUTLINE' },
                {
                    op: 'dimension',
                    kind: 'horizontal',
                    points: [
                        [0, 0],
                        [100, 0],
                    ],
                    location: [50, -15],
                    symbol: '□',
                    height: 3.5,
                    arrow_size: 2.5,
                },
                {
                    op: 'dimension',
                    kind: 'vertical',
                    points: [
                        [0, 0],
                        [0, 100],
                    ],
                    location: [-15, 50],
                    symbol: '□',
                    height: 3.5,
                    arrow_size: 2.5,
                },
                {
                    op: 'dimension',
                    kind: 'diameter',
                    select: { types: ['CIRCLE'] },
                    location: [85, 75],
                    fit: 'H7',
                    height: 3.5,
                    arrow_size: 2.5,
                },
            ],
            output: 'chat-square-h7.dxf',
            previewSteps: true,
        });
        assert.equal(result.status, 'ok', result.error);
        assert.equal(result.steps.length, 0);
        const squareDimensions = result.drawing.actions
            .filter(({ op }) => op === 'dimension')
            .map(({ dimension }) => dimension);
        squareDimensions.forEach(({ measured }, index) => approx(measured, [100, 100, 50][index]));
        assert.ok(
            squareDimensions.every(({ font }) => /^GOST_AU/i.test(font)),
            JSON.stringify(squareDimensions),
        );
        const holeFit = squareDimensions.find(({ measured }) => Math.abs(measured - 50) < 1e-6);
        assert.match(holeFit.text, /H7/);
        assert.deepEqual(holeFit.tolerance, { format: 'deviations', upper: 0.025, lower: 0 });
        const squareDxf = await fs.readFile(path.join(workspace, 'chat-square-h7.dxf'), 'utf8');
        assert.match(squareDxf, /\nDIMENSION\r?\n/);
        assert.match(squareDxf, /GOST_AU/);
        const squarePanels = recipeWebviewPanels().filter((panel) => !squareBefore.has(panel));
        assert.equal(squarePanels.length, 1);
        const squareState = await drawingSnapshot(squarePanels[0], (state) => state.document?.entities?.length >= 5);
        assert.equal(squareState.documentSource, path.join(workspace, 'chat-square-h7.dxf'));
        assert.equal(squareState.dirty, false);
        const squareEntities = squareState.document.entities;
        await log({
            event: 'drawing-editor',
            name: 'square H7',
            title: squarePanels[0].title,
            entityCount: squareEntities.length,
            kinds: squareEntities.map(({ kind }) => kind),
            dimensions: squareState.document.entities
                .filter(({ kind }) => kind === 'dimension')
                .map((entity) => ({
                    dim: entity.dim,
                    text: entity.annotation?.text,
                    gostFont: entity.annotation?.gostFont,
                    tolerance: entity.tolerance,
                    fit: entity.annotation?.fit,
                })),
            squareDimensions,
        });

        // ------------------------------------------ live drawing 2: bushing section
        const bushingBefore = new Set(recipeWebviewPanels());
        result = await invoke('cadcam_create_drawing', {
            actions: [
                { op: 'layer', name: 'BODY', color: 7 },
                { op: 'rectangle', start: [0, 10], end: [50, 20], layer: 'BODY' },
                { op: 'rectangle', start: [0, -20], end: [50, -10], layer: 'BODY' },
                {
                    op: 'hatch',
                    select: { layers: ['BODY'] },
                    point: [25, 15],
                    pattern: 'gost_metal',
                    scale: 0.6,
                    angle: 0,
                    layer: 'BODY',
                },
                {
                    op: 'hatch',
                    select: { layers: ['BODY'] },
                    point: [25, -15],
                    pattern: 'gost_metal',
                    scale: 0.6,
                    angle: 0,
                    layer: 'BODY',
                },
                { op: 'centerline', start: [-5, 0], end: [55, 0] },
                {
                    op: 'dimension',
                    kind: 'vertical',
                    points: [
                        [0, -20],
                        [0, 20],
                    ],
                    location: [-15, 0],
                    symbol: '%%c',
                    fit: 'h12',
                    height: 3.5,
                    arrow_size: 2.5,
                },
                {
                    op: 'dimension',
                    kind: 'vertical',
                    points: [
                        [50, -10],
                        [50, 10],
                    ],
                    location: [65, 0],
                    symbol: '%%c',
                    fit: 'H12',
                    height: 3.5,
                    arrow_size: 2.5,
                },
                {
                    op: 'dimension',
                    kind: 'horizontal',
                    points: [
                        [0, -20],
                        [50, -20],
                    ],
                    location: [25, -33],
                    height: 3.5,
                    arrow_size: 2.5,
                },
            ],
            output: 'chat-bushing-section.dxf',
            previewSteps: true,
        });
        assert.equal(result.status, 'ok', result.error);
        const bushingDimensions = result.drawing.actions
            .filter(({ op }) => op === 'dimension')
            .map(({ dimension }) => dimension);
        bushingDimensions.forEach(({ measured }, index) => approx(measured, [40, 20, 50][index]));
        assert.ok(
            bushingDimensions.every(({ font }) => /^GOST_AU/i.test(font)),
            JSON.stringify(bushingDimensions),
        );
        assert.match(bushingDimensions[0].text, /40 h12/);
        assert.match(bushingDimensions[1].text, /20 H12/);
        assert.match(bushingDimensions[2].text, /50/);
        assert.deepEqual(bushingDimensions[0].tolerance, { format: 'deviations', upper: 0, lower: -0.25 });
        assert.deepEqual(bushingDimensions[1].tolerance, { format: 'deviations', upper: 0.21, lower: 0 });
        assert.equal(bushingDimensions[2].tolerance, undefined);
        assert.equal(result.drawing.actions.filter(({ op }) => op === 'hatch').length, 2);
        assert.equal(result.drawing.actions.filter(({ op }) => op === 'centerline').length, 1);
        const bushingDxf = await fs.readFile(path.join(workspace, 'chat-bushing-section.dxf'), 'utf8');
        assert.equal((bushingDxf.match(/\nHATCH\r?\n/g) ?? []).length, 2);
        assert.match(bushingDxf, /GOST_AU/);
        assert.match(bushingDxf, /DASHDOT|ACAD_ISO04W100|CENTER/i);
        const bushingPanels = recipeWebviewPanels().filter((panel) => !bushingBefore.has(panel));
        assert.equal(bushingPanels.length, 1);
        const bushingState = await drawingSnapshot(bushingPanels[0], (state) => state.document?.entities?.length >= 8);
        const bushingEntities = bushingState.document.entities;
        assert.equal(bushingEntities.filter(({ kind }) => kind === 'hatch').length, 2);
        assert.equal(bushingEntities.filter(({ kind }) => kind === 'dimension').length, 3);
        await log({
            event: 'drawing-editor',
            name: 'bushing section',
            title: bushingPanels[0].title,
            entityCount: bushingEntities.length,
            kinds: bushingEntities.map(({ kind }) => kind),
            hatchPatterns: bushingEntities.filter(({ kind }) => kind === 'hatch').map(({ pattern }) => pattern),
            lines: bushingEntities
                .filter(({ kind }) => kind === 'line')
                .map((entity) => ({ centerline: entity.centerline, dashdot: entity.dashdot, layer: entity.layer })),
            dimensions: bushingEntities
                .filter(({ kind }) => kind === 'dimension')
                .map((entity) => ({
                    dim: entity.dim,
                    text: entity.annotation?.text,
                    gostFont: entity.annotation?.gostFont,
                    tolerance: entity.tolerance,
                })),
            bushingDimensions,
        });

        // ------------------------------------- live drawing 3: arc and lwpolyline
        result = await invoke('cadcam_create_drawing', {
            actions: [
                { op: 'layer', name: 'PRIMITIVES', color: 3, visible: true, locked: false },
                { op: 'line', start: [0, 0], end: [10, 0], layer: 'PRIMITIVES' },
                { op: 'arc', center: [0, 0], radius: 10, start_angle: 0, sweep: 90, layer: 'PRIMITIVES' },
                {
                    op: 'lwpolyline',
                    vertices: [
                        [20, 0],
                        [30, 0],
                        [30, 10],
                    ],
                    closed: false,
                    layer: 'PRIMITIVES',
                },
            ],
            output: 'chat-primitives.dxf',
            previewSteps: false,
        });
        assert.equal(result.status, 'ok', result.error);
        assert.equal(result.drawing.actions.length, 4);
        assert.deepEqual(
            result.drawing.actions.map(({ op }) => op),
            ['layer', 'line', 'arc', 'lwpolyline'],
        );
        assert.equal(result.drawing.entity_count, 3);
        const primitivesDxf = await fs.readFile(path.join(workspace, 'chat-primitives.dxf'), 'utf8');
        assert.match(primitivesDxf, /\nARC\r?\n/);
        assert.match(primitivesDxf, /\nLWPOLYLINE\r?\n/);
        await log({ event: 'check', name: 'arc and lwpolyline live actions', result: result.drawing });

        // ------------------------------------------------ template tools + scene route
        result = await invoke('cadcam_list_templates', { category: 'scene' });
        assert.ok(result.some(({ id }) => id === 'stepped-block'));
        await log({ event: 'check', name: 'list_templates scene', ids: result.map(({ id }) => id) });
        result = await invoke('cadcam_get_template', { id: 'stepped-block' });
        assert.equal(result.parameters.width.type, 'number');
        result = await invoke('cadcam_expand_template', {
            id: 'stepped-block',
            values: { width: 100, height: 60, thickness: 12 },
        });
        assert.deepEqual(result.errors, []);
        assert.equal(result.recipe.version, 1);
        assert.deepEqual(result.recipe.objects[0].size, [100, 60, 12]);
        await fs.writeFile(path.join(workspace, 'template-step.json'), JSON.stringify(result.recipe, null, 2) + '\n');
        result = await invoke('cadcam_run_command', {
            command: 'create3DModel',
            inputs: { scene: 'template-step.json' },
            outputs: { result: 'template-step.step' },
            openPreview: false,
        });
        assert.equal(result.status, 'ok', result.error);
        assert.ok((await fs.stat(path.join(workspace, 'template-step.step'))).size > 0);
        await log({ event: 'check', name: 'template scene -> STEP', files: result.files });

        // ------------------------------------- new dedicated 3D tool: natural cube
        result = await invoke('cadcam_create_3d_model', {
            scene: { version: 1, objects: [{ name: 'cube', primitive: 'box', size: [100, 100, 100] }] },
            output: 'chat-cube.step',
            previewSteps: false,
            openPreview: false,
        });
        assert.equal(result.status, 'ok', result.error);
        const cubeSize = (await fs.stat(path.join(workspace, 'chat-cube.step'))).size;
        assert.ok(cubeSize > 0);
        const cubeStep = await fs.readFile(path.join(workspace, 'chat-cube.step'), 'utf8');
        assert.match(cubeStep, /ISO-10303-21/);
        result = await invoke('cadcam_run_command', {
            command: 'minicad.3d.stats',
            options: { source: 'chat-cube.step', json: true },
        });
        assert.equal(result.status, 'ok', result.error);
        await log({ event: 'check', name: 'cube stats', result });

        // ----------------------------------- native MiniCAD recipe via run_command
        result = await invoke('cadcam_run_command', {
            command: 'createDrawing',
            recipe: {
                version: 1,
                actions: [
                    { op: 'layer', name: 'OUTLINE', color: 7 },
                    { op: 'rectangle', start: [0, 0], end: [70, 50], layer: 'OUTLINE' },
                ],
            },
            outputs: { result: 'cam-plate.dxf' },
            openPreview: false,
        });
        assert.equal(result.status, 'ok', result.error);
        assert.ok((await fs.stat(path.join(workspace, 'cam-plate.dxf'))).size > 0);
        result = await invoke('cadcam_run_command', {
            command: 'minicad.inspect',
            options: { source: 'cam-plate.dxf', geometry: true, json: true },
        });
        assert.equal(result.status, 'ok', result.error);
        await log({ event: 'check', name: 'native inspect', result });

        // ----------------------------------------------------------- CAM + postprocess
        const inspected = await invoke('cadcam_inspect_model', {
            source: 'chat-cube.step',
            views: ['TOP'],
            outputDirectory: 'cube-views',
        });
        assert.equal(inspected.status, 'ok', JSON.stringify(inspected));
        approx(inspected.stats.objects[0].volume, 1000000);
        assert.deepEqual(inspected.stats.objects[0].bounds, [
            [0, 100],
            [0, 100],
            [0, 100],
        ]);
        const { ToolLibrary } = require('../out/technology/library');
        const { readCncProject } = require('../out/minicad/zip');
        const lib = new ToolLibrary(
            async (args) =>
                JSON.parse(
                    (
                        await require('node:util').promisify(require('node:child_process').execFile)(
                            process.env.CADCAM_REAL_MINICAD,
                            args,
                        )
                    ).stdout,
                ),
            database,
        );
        const geometry = JSON.parse(
            readCncProject(
                await fs.readFile(path.join(extension.extensionPath, 'examples', 'fusion_sample.cnc')),
            ).cam.toString(),
        ).tools.find((tool) => tool.type === 'mill_flat' && tool.diameter === 10);
        const saved = await lib.save('milling', { ...geometry, z: 4 });
        const query = {
            machine: 'milling',
            feature: 'outside_profile',
            strategy: 'contour.outside',
            toolKey: saved.key,
            material: 'ISO K',
            toolMaterial: 'Carbide',
            depthMm: 2,
            maxRpm: 6000,
            maxFeedMmMin: 600,
        };
        assert.ok((await invoke('cadcam_list_materials', {})).items.length);
        assert.ok(
            (
                await invoke('cadcam_get_cutting_profiles', {
                    material: query.material,
                    toolMaterial: query.toolMaterial,
                    strategy: query.strategy,
                })
            ).total,
        );
        assert.ok((await invoke('cadcam_list_library_tools', { key: saved.key })).total);
        assert.ok(
            (await invoke('cadcam_machining_rules', { machine: query.machine, feature: query.feature })).preferred
                .length,
        );
        assert.equal(
            (
                await invoke('cadcam_plan_operations', {
                    machine: query.machine,
                    features: [{ id: 'profile', feature: query.feature }],
                })
            ).status,
            'draft',
        );
        const selection = await invoke('cadcam_select_tool', query);
        assert.equal(selection.status, 'candidate', JSON.stringify(selection));
        const candidate = selection.strategies[0].candidates[0];
        const checks = [{ ...query, fingerprint: candidate.fingerprint }];
        const used = await invoke('cadcam_use_library_tool', {
            kind: 'milling',
            key: saved.key,
            fingerprint: candidate.fingerprint,
            source: 'cam-plate.dxf',
            output: 'with-tool.cnc',
            openPreview: false,
        });
        assert.ok(used.tool?.number, JSON.stringify(used));
        const camRecipe = {
            version: 1,
            setup: { name: 'O1001', wcs: 'G54', lcs: 'wcs', stock: [-5, 75, -5, 55, -8, 0] },
            tools: { endMill: { tool: used.tool.number, diameter: geometry.diameter } },
            operations: [
                {
                    kind: 'contour',
                    name: 'Outside',
                    tool: 'endMill',
                    select: { layers: ['OUTLINE'] },
                    parameters: { ...candidate.parameters, top: 0, bottom: -2, safe: 5 },
                },
            ],
        };
        result = await invoke('cadcam_validate_cam', { source: 'with-tool.cnc', recipe: camRecipe, checks });
        assert.equal(result.status, 'ok', JSON.stringify(result));
        result = await invoke('cadcam_generate_cam', {
            source: 'with-tool.cnc',
            checks,
            recipe: camRecipe,
            output: 'chat-cam.cnc',
            openPreview: false,
        });
        assert.equal(result.status, 'ok', result.error);
        assert.ok((await fs.stat(path.join(workspace, 'chat-cam.cnc'))).size > 0);
        result = await invoke('cadcam_postprocess', {
            source: 'chat-cam.cnc',
            postprocessor: 'fanuc',
            output: 'chat-cam.nc',
            openPreview: false,
        });
        assert.equal(result.status, 'ok', result.error);
        const verified = await invoke('cadcam_verify_program', { source: 'chat-cam.cnc', outputDirectory: 'verified' });
        assert.equal(verified.status, 'ok', JSON.stringify(verified));
        const ncText = await fs.readFile(path.join(workspace, 'chat-cam.nc'), 'utf8');
        assert.ok(ncText.length > 0);
        assert.match(ncText, /G54/);
        assert.match(ncText, /G1 Z-2\b/);
        assert.match(ncText, /M30/);
        assert.equal(verified.simulation.verdict, 'passed');
        assert.equal(verified.simulation.collisions, 'clear');
        result = await invoke('cadcam_run_command', {
            command: 'postprocess',
            inputs: { source: 'chat-cam.cnc' },
            parameters: { postprocessor: 'fanuc' },
            outputs: { result: 'chat-cam-generic.nc' },
            openPreview: false,
        });
        assert.equal(result.status, 'ok', result.error);
        assert.ok((await fs.stat(path.join(workspace, 'chat-cam-generic.nc'))).size > 0);
        await log({
            event: 'check',
            name: 'postprocessed',
            files: ['chat-cam.nc', 'chat-cam-generic.nc'],
            ncHead: ncText.slice(0, 200),
        });

        // ---------------------------------------------------------------- G-code tools
        await fs.copyFile(
            path.join(extension.extensionPath, 'examples', 'fanuc-mill.nc'),
            path.join(workspace, 'fanuc-mill.nc'),
        );
        const ncDoc = await vscode.workspace.openTextDocument(path.join(workspace, 'fanuc-mill.nc'));
        await vscode.window.showTextDocument(ncDoc, { viewColumn: vscode.ViewColumn.Active, preview: false });
        result = await invoke('cadcam_analyze_editor', {});
        assert.equal(result.current?.status, 'CLEAN', JSON.stringify(result));
        assert.ok(result.current?.statistics);
        if (mcp) {
            events.length = 0;
            const controller = new AbortController();
            const call = mcp.callTool({ name: 'cadcam_analyze_editor', arguments: {} }, undefined, {
                signal: controller.signal,
            });
            for (let i = 0; i < 100 && !events.includes('Calling cadcam_analyze_editor'); i++) await delay(20);
            assert.ok(events.includes('Calling cadcam_analyze_editor'));
            controller.abort();
            await assert.rejects(call);
            for (let i = 0; i < 100 && !events.includes('Cancelled cadcam_analyze_editor'); i++) await delay(20);
            assert.ok(events.includes('Cancelled cadcam_analyze_editor'));
            await log({ event: 'cancelled', events });
        }
        const editor = vscode.window.activeTextEditor;
        const before = ncDoc.getText();
        const modified = before.replace(/M30/i, 'G01 X123.456 F100\nM30');
        assert.notEqual(modified, before);
        assert.ok(
            await editor.edit((edit) =>
                edit.replace(new vscode.Range(ncDoc.positionAt(0), ncDoc.positionAt(before.length)), modified),
            ),
        );
        assert.ok(ncDoc.isDirty);
        const dirty = await invoke('cadcam_analyze_editor', {});
        assert.equal(dirty.current.version, ncDoc.version);
        assert.notDeepEqual(dirty.current.statistics, result.current.statistics);
        assert.equal(await fs.readFile(ncDoc.fileName, 'utf8'), before);
        await vscode.commands.executeCommand('workbench.action.files.revert');
        result = await invoke('cadcam_run_command', {
            command: 'analyzeGCode',
            inputs: { source: 'fanuc-mill.nc' },
            outputs: { result: 'analysis-report.json' },
            parameters: { language: 'Auto' },
            openPreview: false,
        });
        assert.equal(result.status, 'ok', result.error);
        assert.ok((await fs.stat(path.join(workspace, 'analysis-report.json'))).size > 0);
        await log({ event: 'check', name: 'G-code analyses', files: result.files });

        // ---------------------------------------------------------------- PDF tools
        await fs.writeFile(path.join(workspace, 'drawing.pdf'), drawingPdf());
        result = await invoke('cadcam_inspect_pdf', { file: 'drawing.pdf', page: 1 });
        assert.equal(result.result.pageCount, 2);
        assert.match(result.result.text, /Bracket drawing/);
        assert.ok(result.result.positionedText.some(({ text }) => text === '40'));
        await log({
            event: 'check',
            name: 'inspect PDF page 1',
            text: result.result.text,
            pageCount: result.result.pageCount,
            positionedText: result.result.positionedText.length,
            dimensionCandidates: result.result.dimensionCandidates.length,
        });
        result = await invoke('cadcam_inspect_pdf', { file: 'drawing.pdf', page: 2 });
        assert.equal(result.result.text, 'Notes on page two');
        result = await invoke('cadcam_convert_pdf_to_dxf', {
            file: 'drawing.pdf',
            page: 1,
            output: 'pdf-drawing.dxf',
            scale: 1,
        });
        assert.equal(result.output, path.join(workspace, 'pdf-drawing.dxf'));
        assert.equal(result.geometry.circle, 1);
        assert.equal(result.miniCadInspection.status, 'ok', JSON.stringify(result.miniCadInspection));
        assert.ok(result.miniCadInspection.steps[0].args.includes('--json'));
        const pdfDxf = await fs.readFile(path.join(workspace, 'pdf-drawing.dxf'), 'utf8');
        assert.match(pdfDxf, /\nCIRCLE\r?\n/);
        assert.match(pdfDxf, /PDF_GEOMETRY/);
        // The tool description says an existing output is replaced; verify that path.
        await fs.writeFile(path.join(workspace, 'pdf-drawing.dxf'), 'old DXF');
        result = await invoke('cadcam_convert_pdf_to_dxf', {
            file: 'drawing.pdf',
            page: 1,
            output: 'pdf-drawing.dxf',
            scale: 1,
        });
        assert.equal(result.miniCadInspection.status, 'ok', JSON.stringify(result.miniCadInspection));
        assert.match(await fs.readFile(path.join(workspace, 'pdf-drawing.dxf'), 'utf8'), /\nCIRCLE\r?\n/);
        await log({ event: 'check', name: 'converted PDF to DXF + replaced existing', output: result.output });

        // -------------------------------------------------------------- final summary
        await log({
            event: 'summary',
            status: 'passed',
            durationMs: Date.now() - started,
            generatedFiles: (await fs.readdir(workspace)).filter((name) => name !== 'profile' && name !== 'extensions'),
        });
    } catch (error) {
        await log({ event: 'failure', message: String(error), stack: error?.stack });
        throw error;
    } finally {
        await codex?.close();
        await mcp?.close();
        await listener?.close();
    }
};
