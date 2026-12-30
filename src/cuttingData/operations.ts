import type { NumericField } from '../../types/protocol/cutting';
export const t = (ru: string, en: string) => (document.documentElement.lang === 'ru' ? ru : en);
const names: Record<string, string> = {
    face: t('Торцевое фрезерование', 'Face milling'),
    'contour.chamfer': t('Снятие фаски', 'Chamfer'),
    'contour.inside': t('Внутренний контур', 'Inside contour'),
    'contour.outside': t('Наружный контур', 'Outside contour'),
    'contour.slot': t('Фрезерование паза', 'Slot milling'),
    'adaptive.inside': t('Адаптивная выборка', 'Adaptive clearing'),
    'adaptive.outside': t('Адаптивная обработка снаружи', 'Outside adaptive'),
    'adaptive.round': t('Адаптивная выборка отверстия', 'Round adaptive'),
    'bore.internal': t('Фрезерование отверстия', 'Internal bore'),
    'bore.external': t('Фрезерование бобышки', 'External bore'),
    'drilling.G81': t('Сверление G81', 'Drilling G81'),
    'drilling.G82': t('Сверление с выдержкой G82', 'Dwell drilling G82'),
    'drilling.G83': t('Глубокое сверление G83', 'Peck drilling G83'),
    'drilling.countersink': t('Зенкование', 'Countersinking'),
    'pocket.closed': t('Закрытый карман', 'Closed pocket'),
    'pocket.open': t('Открытый карман', 'Open pocket'),
    'turn.face': t('Подрезка торца', 'Facing'),
    'turn.drill': t('Осевое сверление', 'Axial drilling'),
    'turn.rough.od': t('Наружное черновое точение', 'Rough turning · OD'),
    'turn.rough.id': t('Черновое растачивание', 'Rough boring · ID'),
    'turn.finish.od': t('Наружное чистовое точение', 'Finish turning · OD'),
    'turn.finish.id': t('Чистовое растачивание', 'Finish boring · ID'),
    'turn.groove.face': t('Торцевая канавка', 'Face groove'),
    'turn.groove.id': t('Внутренняя канавка', 'Internal groove'),
    'turn.groove.od': t('Наружная канавка', 'External groove'),
    'turn.thread.id': t('Внутренняя резьба', 'Internal threading'),
    'turn.thread.od': t('Наружная резьба', 'External threading'),
    'threadmill.external': t('Фрезерование наружной резьбы', 'External thread milling'),
    'threadmill.internal': t('Фрезерование внутренней резьбы', 'Internal thread milling'),
    'laser.cut': t('Лазерная резка', 'Laser cutting'),
    engrave: t('Гравировка', 'Engraving'),
    tapping: t('Резьба метчиком', 'Tapping'),
};
export const operation = (id: string) => names[id] ?? id;
export const fields: Record<NumericField, string> = {
    vc: t('Скорость резания', 'Cutting speed'),
    feed: t('Подача', 'Feed'),
    plungePerRev: t('Подача врезания', 'Plunge feed'),
    maxStepdown: t('Глубина прохода', 'Depth of cut'),
    maxStepover: t('Ширина прохода', 'Stepover'),
    maxHelixStep: t('Шаг спирали', 'Helix pitch'),
    maxRadialStep: t('Радиальный шаг', 'Radial step'),
    minHelixRadiusMm: t('Мин. радиус спирали', 'Min. helix radius'),
    minAdaptiveDiameterMm: t('Мин. диаметр', 'Min. diameter'),
    maxDrillDepthMm: t('Глубина сверления', 'Drilling depth'),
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
