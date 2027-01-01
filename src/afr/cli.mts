import { stepInspection } from './node.js';

async function run(request: unknown) {
    if (!request || typeof request !== 'object' || !('source' in request) || typeof request.source !== 'string')
        throw Error('Supply a STEP source path.');
    const points = 'heightPoints' in request ? request.heightPoints : [];
    if (!Array.isArray(points)) throw Error('Expected an array of XY pairs.');
    return stepInspection(request.source, points, true);
}

try {
    process.stdin.setEncoding('utf8');
    let text = '';
    for await (const chunk of process.stdin) text += chunk;
    const input = JSON.parse(text.replace(/^\uFEFF/, ''));
    const output = [];
    for (const request of Array.isArray(input) ? input : [input]) {
        try {
            output.push(await run(request));
        } catch (e) {
            output.push({ version: 1, error: e instanceof Error ? e.message : String(e) });
            process.exitCode = 1;
        }
    }
    process.stdout.write(JSON.stringify(Array.isArray(input) ? output : output[0]) + '\n');
} catch (e) {
    process.stdout.write(JSON.stringify({ version: 1, error: e instanceof Error ? e.message : String(e) }) + '\n');
    process.exitCode = 1;
}
