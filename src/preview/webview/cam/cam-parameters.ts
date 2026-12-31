export type CamParameterGroupId = 'tool' | 'cutting' | 'depths' | 'strategy' | 'other';
type CamParameterMetadata = { group: CamParameterGroupId; labelKey: string; fallback: string; order: number };

const camLabels: Record<string, string> = (() => {
    try {
        const value = JSON.parse(document.body.dataset.camLabels ?? '{}');
        return value && typeof value === 'object' ? (value as Record<string, string>) : {};
    } catch {
        return {};
    }
})();

function camLabel(key: string, fallback: string): string {
    return camLabels[key] ?? fallback;
}

function camParameterName(key: string): string {
    const name = key.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    return name.charAt(0).toUpperCase() + name.slice(1);
}

const camParameterGroupOrder: ReadonlyArray<{ id: CamParameterGroupId; labelKey: string; fallback: string }> = [
    { id: 'tool', labelKey: 'group.tool', fallback: 'Tool' },
    { id: 'cutting', labelKey: 'group.cutting', fallback: 'Cutting data' },
    { id: 'depths', labelKey: 'group.depths', fallback: 'Depths' },
    { id: 'strategy', labelKey: 'group.strategy', fallback: 'Strategy' },
    { id: 'other', labelKey: 'group.other', fallback: 'Parameters' },
];

const camParameterMetadata: Record<string, CamParameterMetadata> = {
    feed_mode: { group: 'cutting', labelKey: 'param.feed_mode', fallback: 'Feed mode', order: 19 },
    spindle_mode: { group: 'cutting', labelKey: 'param.spindle_mode', fallback: 'Spindle mode', order: 8 },
    spindle_direction: {
        group: 'cutting',
        labelKey: 'param.spindle_direction',
        fallback: 'Spindle direction',
        order: 9,
    },
    side: { group: 'strategy', labelKey: 'param.side', fallback: 'Cutting side', order: 1 },
    direction: { group: 'strategy', labelKey: 'param.direction', fallback: 'Toolpath direction', order: 2 },
    pocket_order: { group: 'strategy', labelKey: 'param.pocket_order', fallback: 'Pocket order', order: 3 },
    cycle: { group: 'strategy', labelKey: 'param.cycle', fallback: 'Cycle', order: 4 },
    milling_direction: {
        group: 'strategy',
        labelKey: 'param.milling_direction',
        fallback: 'Milling direction',
        order: 5,
    },
    bore_mode: { group: 'strategy', labelKey: 'param.bore_mode', fallback: 'Bore mode', order: 6 },
    handedness: { group: 'strategy', labelKey: 'param.handedness', fallback: 'Thread direction', order: 7 },
    rough_direction: { group: 'strategy', labelKey: 'param.rough_direction', fallback: 'Roughing direction', order: 8 },
    comment: { group: 'other', labelKey: 'param.comment', fallback: 'Operation comment', order: 1 },
    enabled: { group: 'other', labelKey: 'param.enabled', fallback: 'Enabled', order: 2 },
    tool: { group: 'tool', labelKey: 'param.tool', fallback: 'Tool', order: 5 },
    diameter: { group: 'tool', labelKey: 'param.diameter', fallback: 'Diameter (mm)', order: 10 },
    bore_diameter: { group: 'tool', labelKey: 'param.boreDiameter', fallback: 'Finished diameter (mm)', order: 20 },
    major_diameter: { group: 'tool', labelKey: 'param.majorDiameter', fallback: 'Major diameter (mm)', order: 30 },
    minor_diameter: { group: 'tool', labelKey: 'param.minorDiameter', fallback: 'Minor diameter (mm)', order: 40 },
    pitch: { group: 'tool', labelKey: 'param.pitch', fallback: 'Pitch (mm)', order: 50 },
    thread_pitch: { group: 'tool', labelKey: 'param.threadPitch', fallback: 'Thread pitch (mm)', order: 60 },
    speed: { group: 'cutting', labelKey: 'param.spindleSpeed', fallback: 'Spindle speed (rpm)', order: 10 },
    feed: { group: 'cutting', labelKey: 'param.cuttingFeed', fallback: 'Cutting feed (mm/min)', order: 20 },
    plunge: { group: 'cutting', labelKey: 'param.plungeFeed', fallback: 'Plunge feed (mm/min)', order: 30 },
    coolant: { group: 'cutting', labelKey: 'param.coolant', fallback: 'Use coolant?', order: 40 },
    max_rpm: { group: 'cutting', labelKey: 'param.maxRpm', fallback: 'Maximum spindle speed (rpm)', order: 50 },
    dwell_ms: { group: 'cutting', labelKey: 'param.dwell', fallback: 'Dwell (ms)', order: 60 },
    top: { group: 'depths', labelKey: 'param.top', fallback: 'Top Z (mm)', order: 10 },
    bottom: { group: 'depths', labelKey: 'param.bottom', fallback: 'Bottom Z (mm)', order: 20 },
    safe: { group: 'depths', labelKey: 'param.safe', fallback: 'Safe Z (mm)', order: 30 },
    retract: { group: 'depths', labelKey: 'param.retract', fallback: 'R plane (mm)', order: 40 },
    clearance: { group: 'depths', labelKey: 'param.clearance', fallback: 'Approach clearance (mm)', order: 50 },
    stepdown: { group: 'depths', labelKey: 'param.stepdown', fallback: 'Maximum depth per pass (mm)', order: 60 },
    peck_depth: { group: 'depths', labelKey: 'param.peckDepth', fallback: 'Peck depth (mm)', order: 70 },
    drill_depth: { group: 'depths', labelKey: 'param.drillDepth', fallback: 'Axial depth (mm)', order: 75 },
    helix_step: { group: 'depths', labelKey: 'param.helixStep', fallback: 'Helical step (mm)', order: 80 },
    face_z: { group: 'depths', labelKey: 'param.faceZ', fallback: 'Facing target Z (mm)', order: 82 },
    thread_start_z: { group: 'depths', labelKey: 'param.threadStartZ', fallback: 'Thread start Z (mm)', order: 84 },
    thread_end_z: { group: 'depths', labelKey: 'param.threadEndZ', fallback: 'Thread end Z (mm)', order: 86 },
    thread_depth: { group: 'depths', labelKey: 'param.threadDepth', fallback: 'Total thread depth (mm)', order: 88 },
    thread_first_depth: {
        group: 'depths',
        labelKey: 'param.threadFirstDepth',
        fallback: 'First thread pass depth (mm)',
        order: 90,
    },
    thread_min_depth: {
        group: 'depths',
        labelKey: 'param.threadMinDepth',
        fallback: 'Min. thread pass depth (mm)',
        order: 92,
    },
    radial_step: { group: 'strategy', labelKey: 'param.radialStep', fallback: 'Radial step (mm)', order: 85 },
    stepover: { group: 'strategy', labelKey: 'param.stepover', fallback: 'Stepover (mm)', order: 10 },
    stock_xy: { group: 'strategy', labelKey: 'param.stockXY', fallback: 'XY stock allowance (mm)', order: 20 },
    overrun: { group: 'strategy', labelKey: 'param.overrun', fallback: 'Overrun (mm)', order: 30 },
    stock_z: { group: 'strategy', labelKey: 'param.stockZ', fallback: 'Axial stock allowance (mm)', order: 40 },
    optimal_load: { group: 'strategy', labelKey: 'param.optimalLoad', fallback: 'Adaptive load (mm)', order: 50 },
    tolerance: { group: 'strategy', labelKey: 'param.tolerance', fallback: 'Tolerance (mm)', order: 60 },
    minimum_cutting_radius: {
        group: 'strategy',
        labelKey: 'param.minCuttingRadius',
        fallback: 'Minimum cutting radius (mm, 0 to disable)',
        order: 70,
    },
    lead_enabled: { group: 'strategy', labelKey: 'param.leadEnabled', fallback: 'Lead-in and lead-out', order: 80 },
    entry_method: { group: 'strategy', labelKey: 'param.entryMethod', fallback: 'Entry method', order: 81 },
    ramp_angle: { group: 'strategy', labelKey: 'param.rampAngle', fallback: 'Ramp angle (°)', order: 82 },
    helix_diameter: { group: 'strategy', labelKey: 'param.helixDiameter', fallback: 'Helix diameter (mm)', order: 83 },
    helix_pitch: { group: 'strategy', labelKey: 'param.helixPitch', fallback: 'Helix pitch (mm/rev)', order: 84 },
    helix_direction: { group: 'strategy', labelKey: 'param.helixDirection', fallback: 'Helix direction', order: 86 },
    keep_tool_down: {
        group: 'strategy',
        labelKey: 'param.keepToolDown',
        fallback: 'Keep the tool down between passes?',
        order: 90,
    },
    passes: { group: 'strategy', labelKey: 'param.passes', fallback: 'Radial passes', order: 100 },
    lead_radius: { group: 'strategy', labelKey: 'param.leadRadius', fallback: 'Thread lead radius (mm)', order: 110 },
    lead_to_center: {
        group: 'strategy',
        labelKey: 'param.leadToCenter',
        fallback: 'Lead to the bore centre?',
        order: 120,
    },
    internal: { group: 'strategy', labelKey: 'param.internal', fallback: 'Internal thread', order: 130 },
    thread_finish_passes: {
        group: 'strategy',
        labelKey: 'param.threadFinishPasses',
        fallback: 'Thread finish passes (1–99)',
        order: 140,
    },
    finish_rough: {
        group: 'strategy',
        labelKey: 'param.finishRough',
        fallback: 'Include final roughing pass?',
        order: 150,
    },
    finish_bore: {
        group: 'strategy',
        labelKey: 'param.finishBore',
        fallback: 'Include a finishing bore pass?',
        order: 160,
    },
    reverse_finish: {
        group: 'strategy',
        labelKey: 'param.reverseFinish',
        fallback: 'Finish from the rear towards the front?',
        order: 170,
    },
    allowance: { group: 'strategy', labelKey: 'param.allowance', fallback: 'Radial stock allowance (mm)', order: 180 },
    axial_allowance: {
        group: 'strategy',
        labelKey: 'param.axialAllowance',
        fallback: 'Axial stock allowance (mm)',
        order: 190,
    },
};

function camParameterInfo(
    key: string,
    kind: string,
    properties: Record<string, unknown>,
): { group: CamParameterGroupId; label: string; order: number } {
    if (key === 'speed') {
        if (kind.startsWith('turn_') && properties.spindle_mode === 'G96')
            return {
                group: 'cutting',
                label: camLabel('param.surfaceSpeed', 'Surface speed (m/min)'),
                order: 10,
            };
        return {
            group: 'cutting',
            label: camLabel('param.spindleSpeed', 'Spindle speed (rpm)'),
            order: 10,
        };
    }
    if (key === 'feed') {
        if (kind === 'turn_thread')
            return {
                group: 'cutting',
                label: camLabel('param.threadPitch', 'Thread pitch (mm)'),
                order: 20,
            };
        if (kind.startsWith('turn_'))
            return properties.feed_mode === 'G99'
                ? { group: 'cutting', label: camLabel('param.feedRev', 'Feed (mm/rev)'), order: 20 }
                : { group: 'cutting', label: camLabel('param.feedMin', 'Feed (mm/min)'), order: 20 };
        return {
            group: 'cutting',
            label: camLabel('param.cuttingFeed', 'Cutting feed (mm/min)'),
            order: 20,
        };
    }
    if (key === 'diameter') {
        return kind === 'cutting'
            ? { group: 'tool', label: camLabel('param.kerfWidth', 'Kerf width (mm)'), order: 10 }
            : { group: 'tool', label: camLabel('param.diameter', 'Diameter (mm)'), order: 10 };
    }
    if (key === 'radial_step') {
        if (kind === 'turn_face')
            return {
                group: 'depths',
                label: camLabel('param.axialPassDepth', 'Axial pass depth (mm)'),
                order: 70,
            };
        if (kind.startsWith('turn_'))
            return {
                group: 'depths',
                label: camLabel('param.radialPassDepth', 'Radial pass depth (mm)'),
                order: 70,
            };
        return {
            group: 'strategy',
            label: camLabel('param.radialStep', 'Radial step (mm)'),
            order: 85,
        };
    }
    const metadata = camParameterMetadata[key];
    if (metadata)
        return {
            group: metadata.group,
            label: camLabel(metadata.labelKey, metadata.fallback),
            order: metadata.order,
        };
    return { group: 'other', label: camParameterName(key), order: Number.MAX_SAFE_INTEGER };
}

/** Enum values already known from the recipe contracts used by this extension.
Unknown values are still shown in the select, so native data is never lost. */
function camParameterChoices(key: string, kind: string): string[] | undefined {
    switch (key) {
        case 'direction':
            if (kind === 'face') return ['zigzag', 'oneway'];
            if (['contour', 'pocket', 'adaptive', 'engrave', 'cutting'].includes(kind)) return ['keep', 'cw', 'ccw'];
            return undefined;
        case 'side':
            if (kind === 'contour') return ['inside', 'outside', 'center', 'left', 'right'];
            if (kind === 'pocket') return ['inside', 'left', 'right'];
            if (kind === 'adaptive') return ['inside', 'outside'];
            return undefined;
        case 'pocket_order':
            return kind === 'pocket' ? ['contour', 'depth'] : undefined;
        case 'entry_method':
            if (kind === 'adaptive') return ['helix'];
            if (kind === 'pocket') return ['plunge', 'linear_ramp', 'contour_ramp', 'helix'];
            if (kind === 'contour') return ['plunge', 'linear_ramp', 'contour_ramp'];
            return undefined;
        case 'helix_direction':
            return ['pocket', 'adaptive', 'contour'].includes(kind) ? ['cw', 'ccw'] : undefined;
        case 'cycle':
            return kind === 'drilling' ? ['G81', 'G82', 'G83', 'G84', 'G1/G0'] : undefined;
        case 'bore_mode':
            return kind === 'bore' ? ['internal', 'external'] : undefined;
        case 'milling_direction':
            return kind === 'bore' ? ['climb', 'conventional'] : undefined;
        case 'handedness':
            return kind === 'threadmill' ? ['right', 'left'] : undefined;
        case 'spindle_mode':
            return kind.startsWith('turn_') ? ['G97', 'G96'] : undefined;
        case 'feed_mode':
            return kind.startsWith('turn_') ? ['G99', 'G98'] : undefined;
        case 'rough_direction':
            return kind === 'turn_rough' ? ['z', 'x'] : undefined;
        case 'spindle_direction':
            return kind.startsWith('turn_') ? ['cw', 'ccw'] : undefined;
        default:
            return undefined;
    }
}

export { camLabel, camParameterName, camParameterGroupOrder, camParameterInfo, camParameterChoices };
