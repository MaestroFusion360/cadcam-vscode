import * as vscode from 'vscode';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { Ajv, type ValidateFunction } from 'ajv';

// Keep detailed VS Code prompts out of tools/list. Unknown tools retain their original guidance.
const summaries: Record<string, string> = {
    cadcam_create_drawing:
        'Create editable DXF from ordered actions in mm/degrees. Rectangle uses start/end, circle center/radius. Use unique layers, never invent handles.',
    cadcam_create_3d_model:
        'Build STEP/STP/STL from a v1 scene. See list_commands recipeFormat=sceneRecipe. Confirm overwrites.',
    cadcam_inspect_pdf: 'Inspect one PDF page for text, dimensions and vector geometry.',
    cadcam_convert_pdf_to_dxf: 'Convert a vector PDF page to DXF. Confirm scale (1 for paper size, 10 for 1:10).',
    cadcam_list_commands:
        'Find commands by query or get schemas by commandIds, recipeFormat or app/subcommand. Start existing drawing CAM with workflow=drawing-cam.',
    cadcam_analyze_editor: 'Analyze active NC text including unsaved edits with EGP.',
    cadcam_run_command:
        'Run a catalog command, native subcommand or preset. Prefer dedicated tools. Get arguments from cadcam_list_commands. Confirm overwrites.',
    cadcam_generate_cam:
        'Generate CNC from inspected DXF/DWG/CNC. Follow drawing-cam workflow. Confirm geometry, stock, tools and rates. Validate ordered checks before posting.',
    cadcam_postprocess: 'Post existing CNC to NC (sin840d .mpf, itnc530 .h, otherwise .nc). Verify separately.',
    cadcam_list_templates: 'Find parameterized CAD, scene or CAM templates by category, tags or text.',
    cadcam_get_template: 'Read template parameters, constraints and required layers.',
    cadcam_expand_template: 'Validate confirmed template values and return a v1 recipe without writing files.',
    cadcam_machining_rules:
        'Before CAM, list features by machine, then allowed strategies by feature. Supply confirmed and denied facts.',
    cadcam_select_tool:
        'Screen candidates using verified materials, geometry and machine limits. Use only candidate status. Resolve needs_input without guessing feeds or speeds.',
    cadcam_use_library_tool:
        'Copy selected tool into a new project. Use returned project T and output for subsequent operations.',
    cadcam_list_materials: 'List workpiece and cutter material keys. Never infer grades.',
    cadcam_get_cutting_profiles: 'List approved cutting profiles for a confirmed material pair.',
    cadcam_list_library_tools: 'List MiniCAD tools. Supply key and details=true for geometry.',
    cadcam_plan_operations:
        'Order confirmed features for one setup using after dependencies. Resolve fixture constraints first.',
    cadcam_validate_cam:
        'Validate a private copy. Pass select_tool checks in operation order with strategy, toolKey and fingerprint.',
    cadcam_verify_program:
        'Post FANUC and verify stock and program with EGP in a new directory. Require completed verification.',
    cadcam_inspect_model: 'Inspect STEP/STP/STL. For confirmed setup views use a new output directory.',
};

function compactTool(tool: Tool): Tool {
    const description = summaries[tool.name];
    if (!description) return tool;
    // Remove annotations only. Preserve properties named "description" and all assertion keywords.
    const inputSchema = JSON.parse(
        JSON.stringify(tool.inputSchema, (key, value) =>
            key === 'description' && typeof value === 'string' ? undefined : value,
        ),
    );
    return { name: tool.name, description, inputSchema };
}

export async function listen(extension: vscode.Extension<unknown>, port = 0, log?: (message: string) => void) {
    const allowed = new Set<string>(extension.packageJSON.contributes.languageModelTools.map((t: Tool) => t.name));
    const catalog = () =>
        vscode.lm.tools
            .filter((t) => allowed.has(t.name))
            .map(({ name, description, inputSchema }) => ({
                name,
                description,
                inputSchema: (inputSchema ?? { type: 'object', additionalProperties: false }) as Tool['inputSchema'],
            }));
    const ajv = new Ajv({ strict: false, ownProperties: true });
    const validators = new Map<string, { schema: string; validate: ValidateFunction }>();
    function validator(name: string) {
        const tool = catalog().find((t) => t.name === name);
        if (!tool) throw Error('Unknown CAD/CAM tool');
        const schema = JSON.stringify(tool.inputSchema);
        const cached = validators.get(name);
        if (cached?.schema === schema) return cached.validate;
        const validate = ajv.compile(tool.inputSchema);
        validators.set(name, { schema, validate });
        return validate;
    }
    const sessions = new Map<string, StreamableHTTPServerTransport>();
    const lastUse = new Map<string, number>();
    function forget(id: string) {
        sessions.delete(id);
        lastUse.delete(id);
    }
    const active = new Set<vscode.CancellationTokenSource>();
    let authority = '';
    function newSession() {
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: randomUUID,
            onsessioninitialized(id) {
                sessions.set(id, transport);
                lastUse.set(id, Date.now());
            },
            onsessionclosed(id) {
                forget(id);
            },
        });
        const server = new Server(
            { name: extension.id, version: extension.packageJSON.version },
            { capabilities: { tools: {} } },
        );
        server.setRequestHandler(ListToolsRequestSchema, async () => {
            const tools = catalog().map(compactTool);
            log?.('Listed ' + tools.length + ' tools for ' + server.getClientVersion()?.name);
            return { tools };
        });
        server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
            const source = new vscode.CancellationTokenSource();
            const cancel = () => {
                source.cancel();
                log?.('Cancelled ' + params.name);
            };
            signal.addEventListener('abort', cancel);
            active.add(source);
            try {
                const input = params.arguments ?? {};
                const validate = validator(params.name);
                if (!validate(input)) throw Error(ajv.errorsText(validate.errors));
                signal.throwIfAborted();
                log?.('Calling ' + params.name);
                const result = await vscode.lm.invokeTool(
                    params.name,
                    { input, toolInvocationToken: undefined },
                    source.token,
                );
                signal.throwIfAborted();
                const content = result.content.map((part) => {
                    if (!(part instanceof vscode.LanguageModelTextPart)) throw Error('Unsupported tool result');
                    return { type: 'text' as const, text: part.value };
                });
                const failed = content.some(({ text }) => {
                    try {
                        return ['error', 'cancelled', 'failed'].includes(JSON.parse(text)?.status);
                    } catch {
                        return false;
                    }
                });
                log?.((failed ? 'Failed ' : 'Completed ') + params.name);
                return { content, isError: failed };
            } catch (error) {
                return {
                    isError: true,
                    content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }],
                };
            } finally {
                signal.removeEventListener('abort', cancel);
                active.delete(source);
                source.dispose();
            }
        });
        server.onclose = () => {
            if (transport.sessionId) forget(transport.sessionId);
        };
        return { server, transport };
    }
    async function handle(req: IncomingMessage, res: ServerResponse) {
        const deny = (status: number) => {
            res.writeHead(status).end();
        };
        if (req.url !== '/mcp') return deny(404);
        if (!vscode.workspace.isTrusted || req.headers.host !== authority || req.headers.origin !== undefined)
            return deny(403);
        const id = req.headers['mcp-session-id'];
        if (typeof id === 'string') {
            const transport = sessions.get(id);
            if (!transport) return deny(404);
            lastUse.set(id, Date.now());
            return transport.handleRequest(req, res);
        }
        if (req.method !== 'POST') return deny(400);
        // Clients may disappear without sending DELETE. Reclaim stale sessions under pressure.
        if (sessions.size >= 64) {
            for (const [key, used] of lastUse) {
                if (Date.now() - used > 3600000) await sessions.get(key)?.close();
            }
            if (sessions.size >= 64) return deny(503);
        }
        const { server, transport } = newSession();
        await server.connect(transport);
        try {
            await transport.handleRequest(req, res);
        } finally {
            if (!transport.sessionId) await server.close();
        }
    }
    const http = createServer((req, res) => {
        handle(req, res).catch(() => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
        });
    });
    await new Promise<void>((resolve, reject) => {
        http.once('error', reject);
        http.listen(port, '127.0.0.1', () => resolve());
    });
    const address = http.address();
    if (!address || typeof address === 'string') throw Error('Missing MCP address');
    authority = '127.0.0.1:' + address.port;
    return {
        port: address.port,
        url: 'http://' + authority + '/mcp',
        async close() {
            const stopped = new Promise<void>((resolve) => http.close(() => resolve()));
            for (const source of active) source.cancel();
            http.closeAllConnections();
            await Promise.allSettled([...sessions.values()].map((s) => s.close()));
            sessions.clear();
            await stopped;
        },
    };
}
