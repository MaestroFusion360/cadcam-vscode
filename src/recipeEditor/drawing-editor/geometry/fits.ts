// MiniCAD app/resources/standards/fits.json and app/core/fits.py.
export const table = {
    standard: 'GOST 25346-2013 / GOST 25347-2013',
    tables: '25346 table 1; 25347 tables 6, 20, 21, 22, 23; 25347 table 26',
    source: 'https://meganorm.ru/Data/569/56937.pdf',
    source_text: 'https://internet-law.ru/documents/prod/gost_gosudarstvennyj-standart/7/gost_25859.html',
    nominal_units: 'mm',
    deviation_units: 'um',
    interval: 'lower exclusive, upper inclusive',
    schema_version: 2,
    grade_range: [5, 14] as const,
    calculated_zones: ['H', 'h', 'JS', 'js'],
    tabulated_fields: ['g6', 'f7', 'p6'],
    size_steps_mm: [3, 6, 10, 18, 30, 50, 80, 120, 180, 250, 315, 400, 500],
    it_um: [
        [4, 6, 10, 14, 25, 40, 60, 100, 140, 250],
        [5, 8, 12, 18, 30, 48, 75, 120, 180, 300],
        [6, 9, 15, 22, 36, 58, 90, 150, 220, 360],
        [8, 11, 18, 27, 43, 70, 110, 180, 270, 430],
        [9, 13, 21, 33, 52, 84, 130, 210, 330, 520],
        [11, 16, 25, 39, 62, 100, 160, 250, 390, 620],
        [13, 19, 30, 46, 74, 120, 190, 300, 460, 740],
        [15, 22, 35, 54, 87, 140, 220, 350, 540, 870],
        [18, 25, 40, 63, 100, 160, 250, 400, 630, 1000],
        [20, 29, 46, 72, 115, 185, 290, 460, 720, 1150],
        [23, 32, 52, 81, 130, 210, 320, 520, 810, 1300],
        [25, 36, 57, 89, 140, 230, 360, 570, 890, 1400],
        [27, 40, 63, 97, 155, 250, 400, 630, 970, 1550],
    ],
    fundamental_um: {
        g: { boundary: 'upper', values: [-2, -4, -5, -6, -7, -9, -10, -12, -14, -15, -17, -18, -20] },
        f: { boundary: 'upper', values: [-6, -10, -13, -16, -20, -25, -30, -36, -43, -50, -56, -62, -68] },
        p: { boundary: 'lower', values: [6, 12, 15, 18, 22, 26, 32, 37, 43, 50, 56, 62, 68] },
    },
};

const [first, last] = table.grade_range;
export const fields = [
    ...table.calculated_zones.flatMap((zone) =>
        Array.from({ length: last - first + 1 }, (_, index) => zone + (index + first)),
    ),
    ...table.tabulated_fields,
];

/**
 * @param {number} mm
 * @param {string} field
 */
export function lookupFit(mm: number, field: string) {
    const step = table.size_steps_mm.findIndex((limit) => mm <= limit);
    if (!(mm > 0) || step < 0 || !fields.includes(field)) return;
    const zone = field.replace(/\d+$/, '');
    const grade = Number(field.slice(zone.length));
    const width = table.it_um[step]?.[grade - first];
    if (width === undefined) return;
    let lower = 0;
    if (zone === 'h') lower = -width;
    else if (zone === 'JS' || zone === 'js') lower = -width / 2;
    else if (zone !== 'H') {
        const boundary =
            zone === 'g'
                ? table.fundamental_um.g
                : zone === 'f'
                  ? table.fundamental_um.f
                  : zone === 'p'
                    ? table.fundamental_um.p
                    : undefined;
        if (!boundary) return;
        const deviation = boundary.values[step];
        if (deviation === undefined) return;
        lower = deviation - (boundary.boundary === 'upper' ? width : 0);
    }
    return { upper: (lower + width) / 1000, lower: lower / 1000 };
}
