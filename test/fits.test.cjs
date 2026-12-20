const assert = require('node:assert/strict');
const { test, before } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
let lookupFit, table;
before(async () => {
    ({ lookupFit, table } = await import('../resources/recipe-editor/drawing-editor/geometry/fits.js'));
});

function check(mm, field, upper, lower) {
    assert.deepEqual(lookupFit(mm, field), { upper: upper / 1000, lower: lower / 1000 }, mm + ' ' + field);
}

test('H7 uses the upper-inclusive nominal size steps', () => {
    const steps = [3, 6, 10, 18, 30, 50, 80, 120, 180, 250, 315, 400, 500];
    const widths = [10, 12, 15, 18, 21, 25, 30, 35, 40, 46, 52, 57, 63];
    steps.forEach((end, i) => {
        const start = i ? steps[i - 1] + 0.01 : 1;
        for (const mm of [start, (start + end) / 2, end]) check(mm, 'H7', widths[i], 0);
    });
    for (const mm of [-1, 0, 500.01, NaN, Infinity]) assert.equal(lookupFit(mm, 'H7'), undefined);
});
test('tabulated shaft and hole deviations in micrometres', () => {
    check(3, 'H7', 10, 0);
    check(10, 'H7', 15, 0);
    check(25, 'H7', 21, 0);
    check(25, 'f7', -20, -41);
    check(10, 'g6', -5, -14);
    check(12, 'g6', -6, -17);
    check(25, 'p6', 35, 22);
    check(50, 'h6', 0, -16);
    for (const field of ['', 'H4', 'H15', 'F7', 'f6', 'g7', 'p7', 'js15', 'K7', 'h06'])
        assert.equal(lookupFit(25, field), undefined);
});
test('JS and js retain half micrometres for odd IT widths (ISO 286-1 figures 8 and 9)', () => {
    for (const zone of ['JS', 'js']) {
        for (const [mm, grade, it] of [
            [25, 7, 21],
            [25, 8, 33],
            [12, 9, 43],
            [150, 10, 160],
            [200, 10, 185],
            [250, 11, 290],
        ]) {
            check(mm, zone + grade, it / 2, -it / 2);
        }
    }
});

const checkout = process.env.CADCAM_MINICAD_SOURCE || path.resolve(__dirname, '../../minicad');
const reference = path.join(checkout, 'app/resources/standards/fits.json');
test(
    'the entire fits table matches MiniCAD',
    { skip: !fs.existsSync(reference) && 'MiniCAD checkout unavailable' },
    () => {
        assert.deepEqual(table, JSON.parse(fs.readFileSync(reference, 'utf8')));
    },
);
