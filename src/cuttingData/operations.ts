import type { NumericField } from '../../types/protocol/cutting';
import { t } from '../libraryUi/localization';
export { t };
const names: Record<string, string> = {
    face: t('Face milling'),
    'contour.chamfer': t('Chamfer'),
    'contour.inside': t('Inside contour'),
    'contour.outside': t('Outside contour'),
    'contour.slot': t('Slot milling'),
    'adaptive.inside': t('Adaptive clearing'),
    'adaptive.outside': t('Outside adaptive'),
    'adaptive.round': t('Round adaptive'),
    'bore.internal': t('Internal bore'),
    'bore.external': t('External bore'),
    'drilling.G81': t('Drilling G81'),
    'drilling.G82': t('Dwell drilling G82'),
    'drilling.G83': t('Peck drilling G83'),
    'drilling.countersink': t('Countersinking'),
    'pocket.closed': t('Closed pocket'),
    'pocket.open': t('Open pocket'),
    'turn.face': t('Facing'),
    'turn.drill': t('Axial drilling'),
    'turn.rough.od': t('Rough turning · OD'),
    'turn.rough.id': t('Rough boring · ID'),
    'turn.finish.od': t('Finish turning · OD'),
    'turn.finish.id': t('Finish boring · ID'),
    'turn.groove.face': t('Face groove'),
    'turn.groove.id': t('Internal groove'),
    'turn.groove.od': t('External groove'),
    'turn.thread.id': t('Internal threading'),
    'turn.thread.od': t('External threading'),
    'threadmill.external': t('External thread milling'),
    'threadmill.internal': t('Internal thread milling'),
    'laser.cut': t('Laser cutting'),
    engrave: t('Engraving'),
    tapping: t('Tapping'),
};
export const operation = (id: string) => names[id] ?? id;
export const fields: Record<NumericField, string> = {
    vc: t('Cutting speed'),
    feed: t('Feed'),
    plungePerRev: t('Plunge feed'),
    maxStepdown: t('Depth of cut'),
    maxStepover: t('Stepover'),
    maxHelixStep: t('Helix pitch'),
    maxRadialStep: t('Radial step'),
    minHelixRadiusMm: t('Min. helix radius'),
    minAdaptiveDiameterMm: t('Min. diameter'),
    maxDrillDepthMm: t('Drilling depth'),
};
export function parameters(id: string): NumericField[] {
    const keys: NumericField[] = ['vc', 'feed'];
    if (id.startsWith('turn.')) {
        if (/^turn\.(rough|face|groove)/.test(id)) keys.push('maxStepdown');
        if (id === 'turn.drill') keys.push('maxDrillDepthMm');
    } else if (id.startsWith('drilling.') || id === 'tapping') {
        keys.push('maxDrillDepthMm');
        if (id === 'drilling.G83') keys.push('maxStepdown');
    } else {
        if (!/^(bore|threadmill)/.test(id)) keys.push('maxStepdown');
        if (/^(face|pocket|adaptive)/.test(id)) keys.push('maxStepover');
        keys.push('plungePerRev');
        if (id.startsWith('bore.')) keys.push('maxHelixStep');
        if (id === 'bore.internal') keys.push('maxRadialStep');
        if (id === 'bore.internal' || id === 'adaptive.round') keys.push('minHelixRadiusMm');
        if (id === 'adaptive.round') keys.push('minAdaptiveDiameterMm');
    }
    return keys;
}
