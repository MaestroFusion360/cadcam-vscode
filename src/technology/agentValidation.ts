import { isDeepStrictEqual } from 'node:util';
import { record, message } from '../core/model';
import { applicableStrategy } from './rules';
import { parseFacts, evaluateFeature } from './conditions';
import { fingerprint, positive, type LibrarySnapshot } from './library';
import type { CuttingDataStore } from './cuttingDatabase';
import { parseSelection, rankTools } from './selectTool';

type Row = Record<string, unknown>;
function checkOperation(
    op: Row,
    check: Row,
    recipe: Row,
    project: Row,
    store: CuttingDataStore,
    snapshot: LibrarySnapshot,
) {
    const setup = record(recipe.setup) ? recipe.setup : {};
    const original = record(project.setup) ? project.setup : {};
    const machine = setup.machine ?? original.machine ?? 'milling';
    if (check.machine !== machine || typeof check.feature !== 'string' || typeof check.strategy !== 'string')
        throw Error('Check machine, feature and strategy against Setup.');
    if (machine === 'cutting') {
        const s = applicableStrategy(store.catalog(), machine, check.feature, check.strategy);
        const decision = evaluateFeature(s.requires, s.checks, parseFacts(check), s.forbids);
        if (
            op.kind !== s.kind ||
            decision.status !== 'eligible_for_tool_check' ||
            Object.entries(s.parameters).some(
                ([k, v]) => !record(op.parameters) || !isDeepStrictEqual(op.parameters[k], v),
            )
        )
            throw Error('Invalid cutting strategy or missing prerequisites.');
        return;
    }
    const q = parseSelection(check);
    if (!q.toolKey || !q.strategy || !q.material || !q.toolMaterial)
        throw Error('Supply toolKey, material and toolMaterial from select_tool.');
    const entry = snapshot.tools.find((e) => e.kind === q.machine && e.key === q.toolKey);
    if (!entry || fingerprint(entry) !== check.fingerprint) throw Error('Tool missing or changed. Select again.');
    const { rules, profiles } = store.selection(q.material, q.toolMaterial);
    const selected = rankTools(rules, snapshot, profiles, q);
    if (!('candidates' in selected) || selected.nativeKind !== op.kind)
        throw Error('Operation kind conflicts with strategy.');
    const candidate = selected.candidates[0];
    if (!candidate?.parameters || candidate.status !== 'candidate')
        throw Error('No approved candidate: ' + JSON.stringify(candidate?.missing ?? selected.rejected));
    const turning = q.machine === 'turning';
    const tool = turning
        ? op.insert
        : record(recipe.tools) && typeof op.tool === 'string' && Object.hasOwn(recipe.tools, op.tool)
          ? recipe.tools[op.tool]
          : undefined;
    if (!record(tool)) throw Error('Use a named milling tool or an existing numbered insert.');
    const number = turning ? tool.number : tool.tool;
    if (!positive(number) || !Number.isInteger(number)) throw Error('Missing assigned project T.');
    if (turning && Object.keys(tool).some((k) => k !== 'number')) throw Error('Use the saved insert by number only.');
    const table = turning ? project.turning_tool_table : project.tools;
    const found = Array.isArray(table) ? table.filter((t) => record(t) && t.number === number) : [];
    if (found.length !== 1 || fingerprint({ ...entry, tool: found[0] }) !== check.fingerprint)
        throw Error('Project T' + number + ' does not match the selected library geometry.');
    if (!turning && tool.diameter !== entry.tool.diameter) throw Error('Tool diameter mismatch.');
    const p = record(op.parameters) ? op.parameters : {};
    const actual = { ...tool, ...p };
    for (const [k, v] of Object.entries(candidate.parameters)) {
        if (v === undefined) continue;
        if (!isDeepStrictEqual(actual[k], v) || (Object.hasOwn(tool, k) && !isDeepStrictEqual(tool[k], v)))
            throw Error('Expected ' + k + ' = ' + String(v) + ' from select_tool.');
    }
    if (!turning) {
        for (const offset of ['h', 'd'])
            if (actual[offset] !== undefined && actual[offset] !== found[0][offset])
                throw Error('Project tool offset mismatch: ' + offset);
        if (
            op.kind === 'threadmill' &&
            (actual.pitch !== q.pitchMm ||
                actual.major_diameter !== q.diameterMm ||
                actual.minor_diameter !== q.minorDiameterMm)
        )
            throw Error('Thread dimensions differ from selection.');
        if (
            typeof actual.top !== 'number' ||
            typeof actual.bottom !== 'number' ||
            typeof actual.safe !== 'number' ||
            actual.safe <= actual.top ||
            actual.bottom >= actual.top
        )
            throw Error('Require safe > top > bottom.');
        if (q.depthMm !== undefined && actual.top - actual.bottom > q.depthMm + 1e-8)
            throw Error('Programmed depth exceeds screened depth.');
        if (
            (typeof actual.bore_diameter === 'number' &&
                q.diameterMm !== undefined &&
                actual.bore_diameter !== q.diameterMm) ||
            (typeof actual.thread_pitch === 'number' && q.pitchMm !== undefined && actual.thread_pitch !== q.pitchMm)
        )
            throw Error('Feature dimensions differ from selection.');
        if (actual.tool !== number || actual.diameter !== entry.tool.diameter)
            throw Error('Operation overrides tool geometry.');
    } else if (typeof actual.drill_depth === 'number' && q.depthMm !== undefined && actual.drill_depth > q.depthMm)
        throw Error('Drilling exceeds screened depth.');
}
export function checkRecipe(
    recipe: unknown,
    checks: unknown,
    project: unknown,
    store: CuttingDataStore,
    snapshot: LibrarySnapshot,
) {
    if (
        !record(project) ||
        project.status === 'error' ||
        !record(recipe) ||
        recipe.version !== 1 ||
        !Array.isArray(recipe.operations) ||
        !recipe.operations.length
    )
        throw Error('Expected project summary and CAM Recipe v1.');
    if (!Array.isArray(checks) || checks.length !== recipe.operations.length)
        throw Error('Supply one technology check per operation, in recipe order.');
    const errors: { operation: number; reason: string }[] = [];
    const seen = new Set<string>();
    recipe.operations.forEach((op: unknown, index: number) => {
        try {
            if (!record(op) || !record(checks[index])) throw Error('Missing operation or check.');
            const identity = JSON.stringify([op.kind, op.select, op.tool, op.insert, op.parameters]);
            if (seen.has(identity)) throw Error('Duplicate operation.');
            seen.add(identity);
            checkOperation(op, checks[index], recipe, project, store, snapshot);
        } catch (e) {
            errors.push({ operation: index + 1, reason: message(e) });
        }
    });
    return errors;
}
