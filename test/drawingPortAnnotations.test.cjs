const { test } = require('node:test');
const {
    assert,
    path,
    port,
    layer,
    line,
    square,
    linePoints,
    findElement,
    browserPort,
    construction,
    promisify,
    execFile,
} = require('./drawingPort.helpers.cjs');

test('surface, datum and GDT annotations edit through the dialog and round-trip', async () => {
    const ui = await browserPort();
    const editAnnotation = () => {
        const button = ui.element('properties').children.find((child) => child.id === 'edit-annotation');
        assert.ok(button, 'Edit annotation button');
        button.onclick();
    };
    ui.load();
    ui.tool('Surface Finish');
    ui.points([[10, 20]]);
    assert.equal(ui.document().entities.length, 1);
    assert.equal(ui.document().entities[0].kind, 'symbol');
    assert.equal(ui.document().entities[0].family, 'surface');
    ui.click('all');
    editAnnotation();
    assert.equal(ui.element('symbol-dialog').open, true);
    assert.equal(ui.element('symbol-title').textContent, 'Surface Finish');
    ui.element('surface-type').value = 'Removal required';
    ui.element('surface-parameter').value = 'Rz';
    ui.element('surface-value').value = '3,2';
    ui.element('surface-parenthesized').checked = true;
    ui.element('symbol-scale').value = '2';
    ui.element('symbol-rotation').value = '90';
    ui.element('symbol-height').value = '10';
    ui.element('symbol-form').onsubmit({ preventDefault() {} });
    assert.equal(ui.element('symbol-dialog').open, false, ui.element('symbol-error').textContent);
    let surface = ui.document().entities[0];
    assert.equal(surface.surface_type, 'Removal required');
    assert.equal(surface.parameter, 'Rz');
    assert.equal(surface.value, '3,2');
    assert.equal(surface.parenthesized_sign, true);
    assert.equal(surface.scale, 2);
    assert.equal(surface.height, 10);
    assert.ok(Math.abs(surface.angle - Math.PI / 2) < 1e-12);
    const exported = ui.exportDXF();
    assert.match(exported, /MC_SYMBOL_/);
    assert.match(exported, /MINICAD_ANNOTATION/);
    ui.openDXF(exported);
    surface = ui.document().entities[0];
    assert.equal(surface.kind, 'symbol');
    assert.equal(surface.family, 'surface');
    assert.equal(surface.surface_type, 'Removal required');
    assert.equal(surface.parameter, 'Rz');
    assert.equal(surface.scale, 2);
    assert.ok(Math.abs(surface.angle - Math.PI / 2) < 1e-12);

    ui.load();
    ui.tool('Datum');
    ui.points([[0, 0]]);
    ui.click('all');
    editAnnotation();
    assert.equal(ui.element('symbol-title').textContent, 'Datum');
    ui.element('symbol-datum').value = 'Б';
    ui.element('symbol-form').onsubmit({ preventDefault() {} });
    assert.equal(ui.element('symbol-dialog').open, false, ui.element('symbol-error').textContent);
    assert.equal(ui.document().entities[0].family, 'datum');
    assert.equal(ui.document().entities[0].datum, 'Б');

    ui.load();
    ui.tool('Geometric Tolerance');
    ui.points([[0, 0]]);
    ui.click('all');
    editAnnotation();
    assert.equal(ui.element('symbol-title').textContent, 'Geometric Tolerance');
    ui.element('gdt-type').value = 'Position';
    ui.element('gdt-tolerance').value = '0,05';
    ui.element('gdt-datum-1').value = 'A';
    ui.element('gdt-datum-modifier-1').value = 'M';
    ui.element('gdt-datum-2').value = 'B';
    ui.element('gdt-prefix').value = '\u2300';
    ui.element('gdt-modifier').value = 'M';
    ui.element('symbol-form').onsubmit({ preventDefault() {} });
    assert.equal(ui.element('symbol-dialog').open, false, ui.element('symbol-error').textContent);
    const gdt = ui.document().entities[0];
    assert.equal(gdt.family, 'gdt');
    assert.equal(gdt.gdt_type, 'Position');
    assert.equal(gdt.tolerance, '0,05');
    assert.deepEqual(gdt.datums, [
        { label: 'A', modifier: 'M' },
        { label: 'B', modifier: '' },
    ]);
    assert.equal(gdt.tolerance_prefix, '\u2300');
    assert.equal(gdt.diameter, true);
    ui.openDXF(ui.exportDXF());
    const roundTripped = ui.document().entities[0];
    assert.equal(roundTripped.family, 'gdt');
    assert.equal(roundTripped.gdt_type, 'Position');
    assert.deepEqual(roundTripped.datums, gdt.datums);
    assert.equal(roundTripped.tolerance_prefix, '\u2300');
    assert.equal(roundTripped.diameter, true);
});

test('symbol annotations follow move, rotate and scale transforms', async () => {
    const ui = await browserPort();
    ui.load();
    ui.tool('Surface Finish');
    ui.points([[10, 20]]);
    ui.click('all');
    ui.tool('Move');
    ui.points([
        [0, 0],
        [2, 3],
    ]);
    let entity = ui.document().entities[0];
    assert.deepEqual(entity.p, [12, 23]);
    ui.tool('Rotate');
    ui.points([
        [12, 23],
        [13, 23],
        [12, 24],
    ]);
    entity = ui.document().entities[0];
    assert.ok(Math.abs(entity.angle - Math.PI / 2) < 1e-12);
    assert.deepEqual(entity.p, [12, 23]);
    ui.tool('Scale');
    ui.points([
        [12, 23],
        [13, 23],
        [14, 23],
    ]);
    entity = ui.document().entities[0];
    assert.equal(entity.scale, 2);
    assert.equal(entity.height, 5);
});

test('the Properties layer selector changes the selected entity layer', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [10, 0])], { 0: layer(), A: layer() });
    ui.click('all');
    const findLayerField = (node) => {
        if (node.textContent === 'Layer' && node.children?.length) return node;
        for (const child of node.children ?? []) {
            const found = findLayerField(child);
            if (found) return found;
        }
        return undefined;
    };
    const field = findLayerField(ui.element('properties'));
    assert.ok(field, 'Layer property');
    const select = field.children[0];
    select.value = 'A';
    select.onchange();
    assert.equal(ui.document().entities[0].layer, 'A');
    assert.match(ui.exportDXF(), /AcDbEntity\n8\nA/);
    ui.openDXF(ui.exportDXF());
    assert.equal(ui.document().entities[0].layer, 'A');

    ui.load([line([0, 0], [10, 0], '0'), line([0, 5], [10, 5], '0')], { 0: layer(), A: layer() });
    ui.click('all');
    const multiField = findLayerField(ui.element('properties'));
    assert.ok(multiField, 'Multi-selection layer property');
    const multiSelect = multiField.children[0];
    multiSelect.value = 'A';
    multiSelect.onchange();
    assert.deepEqual(
        ui.document().entities.map((entity) => entity.layer),
        ['A', 'A'],
    );
});

test('the layer context menu moves selected geometry to another layer', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [10, 0])], { 0: layer(), A: layer() });
    ui.click('all');
    const previousBody = globalThis.document.body;
    globalThis.document.body = globalThis.document.createElement('div');
    try {
        const row = ui
            .element('layers')
            .children.find((entry) => entry.children.some((child) => child.textContent === 'A'));
        const layerButton = row.children.find((child) => child.textContent === 'A');
        layerButton.oncontextmenu({ preventDefault() {}, stopPropagation() {}, clientX: 20, clientY: 30 });
        const menu = globalThis.document.body.children.find((child) => child.className === 'canvas-menu');
        assert.ok(menu, 'Layer context menu');
        menu.children[0].onclick();
        assert.equal(ui.document().entities[0].layer, 'A');
    } finally {
        globalThis.document.body = previousBody;
    }
});

test('selected geometry can be assigned to another layer', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [10, 0])], { 0: layer(), A: layer() });
    const row = ui
        .element('layers')
        .children.find((entry) => entry.children.some((child) => child.textContent === 'A'));
    const [layerButton, visibility, lock, color] = row.children;
    assert.equal(visibility.className, 'layer-visibility');
    assert.equal(lock.className, 'layer-lock');
    assert.equal(color.type, 'color');
    const assign = ui.element('assignLayer');
    assert.equal(assign.disabled, true);
    ui.click('all');
    assert.equal(assign.disabled, true);
    layerButton.onclick();
    assert.equal(ui.editor.getViewState().layer, 'A');
    assert.equal(layerButton.attributes['aria-pressed'], 'true');
    assert.equal(assign.disabled, false);
    assert.equal(assign.textContent, 'Move selection to layer A');
    lock.checked = true;
    lock.onchange();
    assert.equal(assign.disabled, true);
    lock.checked = false;
    lock.onchange();
    assert.equal(assign.disabled, false);
    ui.click('assignLayer');
    assert.equal(ui.document().entities[0].layer, 'A');
    assert.equal(assign.disabled, true);
});

test('text drags freely in Select mode and commits one undo step', async () => {
    const ui = await browserPort();
    ui.load([{ kind: 'text', p: [10, 20], text: 'A', height: 5, top: true, layer: '0' }]);
    ui.click('select');
    const canvas = ui.element('canvas');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    canvas.setPointerCapture = () => {};
    const start = ui.editor.worldToScreen([11, 18]);
    const end = ui.editor.worldToScreen([21, 28]);
    const event = (point, button = 0) => ({
        button,
        clientX: point[0],
        clientY: point[1],
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        pointerId: 1,
        preventDefault() {},
    });
    try {
        canvas.events.pointerdown(event(start));
        assert.deepEqual([...ui.selection()], [1]);
        canvas.events.pointermove(event(end));
        assert.equal(ui.document().entities[0].p[0], 10);
        canvas.events.pointerup(event(end));
        assert.deepEqual(ui.document().entities[0].p, [20, 30]);
        ui.click('undo');
        assert.deepEqual(ui.document().entities[0].p, [10, 20]);
    } finally {
        delete canvas.getBoundingClientRect;
        delete canvas.setPointerCapture;
    }
});

test('copy and paste pick the base and insertion points', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [10, 0])]);
    ui.click('all');
    const canvas = ui.element('canvas');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    const pick = (point) => {
        const [clientX, clientY] = ui.editor.worldToScreen(point);
        canvas.events.pointerdown({ button: 0, clientX, clientY, preventDefault() {} });
    };
    try {
        ui.click('copySel');
        assert.equal(ui.element('mode').textContent, 'Copy base point');
        assert.match(ui.element('status').textContent, /Pick the copy base point/);
        pick([3, 4]);
        assert.match(ui.element('status').textContent, /Copied 1 entities/);
        assert.deepEqual([...ui.selection()], [1]);

        ui.key('v', { ctrlKey: true, code: 'KeyV' });
        assert.equal(ui.element('mode').textContent, 'Paste insertion point');
        assert.match(ui.element('status').textContent, /Pick the paste insertion point/);
        pick([13, 14]);
        assert.equal(ui.document().entities.length, 2);
        assert.deepEqual(linePoints(ui.document().entities[1]), [
            [10, 10],
            [20, 10],
        ]);
        assert.match(ui.element('status').textContent, /Pasted 1 entities/);
    } finally {
        delete canvas.getBoundingClientRect;
    }
});

test('Ctrl+C, Ctrl+X and Ctrl+V work in a Russian layout and pick both points', async () => {
    const ui = await browserPort();
    ui.load([line([5, 5], [15, 5])]);
    ui.click('all');
    const canvas = ui.element('canvas');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    const pick = (point) => {
        const [clientX, clientY] = ui.editor.worldToScreen(point);
        canvas.events.pointerdown({ button: 0, clientX, clientY, preventDefault() {} });
    };
    try {
        ui.key('\u0441', { ctrlKey: true, code: 'KeyC' });
        assert.equal(ui.element('mode').textContent, 'Copy base point');
        pick([5, 5]);
        assert.match(ui.element('status').textContent, /Copied 1 entities/);

        ui.key('\u0447', { ctrlKey: true, code: 'KeyX' });
        assert.equal(ui.element('mode').textContent, 'Cut base point');
        pick([0, 0]);
        assert.equal(ui.document().entities.length, 0);
        assert.match(ui.element('status').textContent, /Cut 1 entities/);

        ui.key('\u043c', { ctrlKey: true, code: 'KeyV' });
        assert.equal(ui.element('mode').textContent, 'Paste insertion point');
        pick([20, 20]);
        assert.equal(ui.document().entities.length, 1);
        assert.deepEqual(linePoints(ui.document().entities[0]), [
            [25, 25],
            [35, 25],
        ]);
    } finally {
        delete canvas.getBoundingClientRect;
    }
});

test('rectangle and circle properties edit existing geometry from the command bar', async () => {
    const ui = await browserPort();
    const host = ui.element('selection-properties');
    const control = (id) => findElement(host, id);
    ui.load();
    ui.tool('Rectangle');
    ui.points([
        [0, 0],
        [10, 10],
    ]);
    assert.deepEqual(ui.selection(), [1]);
    ui.click('select');
    assert.equal(ui.element('mode').textContent, 'Rectangle properties');
    assert.equal(control('selection-property-width').value, '10');
    assert.equal(control('selection-property-height').value, '10');
    control('selection-property-width').value = '20';
    control('selection-property-height').value = '15';
    control('selection-apply').click();
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [0, 0],
        [20, 0],
        [20, 15],
        [0, 15],
    ]);
    assert.equal(ui.element('status').textContent, 'Geometry updated');

    ui.load();
    ui.tool('Circle');
    ui.points([
        [10, 20],
        [15, 20],
    ]);
    assert.deepEqual(ui.selection(), [1]);
    ui.click('select');
    assert.equal(ui.element('mode').textContent, 'Circle properties');
    assert.equal(control('selection-property-radius').value, '5');
    control('selection-property-x').value = '30';
    control('selection-property-y').value = '40';
    control('selection-property-radius').value = '7';
    control('selection-apply').click();
    assert.deepEqual(ui.document().entities[0].vertices, [
        [37, 40, 1],
        [23, 40, 1],
    ]);

    ui.load();
    ui.tool('Line');
    ui.points([
        [0, 0],
        [10, 0],
    ]);
    assert.deepEqual(ui.selection(), [1]);
    ui.click('select');
    assert.equal(ui.element('mode').textContent, 'Line properties');
    assert.equal(control('selection-property-length').value, '10');
    control('selection-property-length').value = '20';
    control('selection-property-angle').value = '90';
    control('selection-apply').click();
    const line = ui.document().entities[0];
    assert.ok(Math.abs(line.vertices[1][0]) < 1e-9);
    assert.ok(Math.abs(line.vertices[1][1] - 20) < 1e-9);
});

test('arc, ellipse, point and XLine geometry edit from the command bar', async () => {
    const ui = await browserPort();
    const host = ui.element('selection-properties');
    const control = (id) => findElement(host, id);
    ui.load([
        {
            kind: 'arc',
            vertices: [
                [0, 0, 1],
                [20, 0, 0],
            ],
            closed: false,
            layer: '0',
        },
    ]);
    ui.click('select');
    ui.click('all');
    assert.equal(ui.element('mode').textContent, 'Arc properties');
    control('selection-property-x').value = '5';
    control('selection-property-y').value = '6';
    control('selection-property-radius').value = '12';
    control('selection-apply').click();
    const arc = ui.document().entities[0];
    assert.ok(Math.abs(arc.vertices[0][0] + 7) < 1e-9);
    assert.ok(Math.abs(arc.vertices[0][1] - 6) < 1e-9);
    assert.ok(Math.abs(arc.vertices[0][2] - 1) < 1e-9);
    assert.ok(Math.abs(arc.vertices[1][0] - 17) < 1e-9);
    assert.ok(Math.abs(arc.vertices[1][1] - 6) < 1e-9);

    ui.load([{ kind: 'ellipse', center: [0, 0], major: [10, 0], ratio: 0.5, layer: '0' }]);
    ui.click('select');
    ui.click('all');
    assert.equal(ui.element('mode').textContent, 'Ellipse properties');
    control('selection-property-width').value = '20';
    control('selection-property-height').value = '10';
    control('selection-property-angle').value = '90';
    control('selection-apply').click();
    const ellipse = ui.document().entities[0];
    assert.ok(Math.abs(ellipse.major[0]) < 1e-9);
    assert.ok(Math.abs(ellipse.major[1] - 20) < 1e-9);
    assert.ok(Math.abs(ellipse.ratio - 0.5) < 1e-9);

    ui.load([{ kind: 'point', p: [5, 6], layer: '0' }]);
    ui.click('select');
    ui.click('all');
    assert.equal(ui.element('mode').textContent, 'Point properties');
    control('selection-property-x').value = '7';
    control('selection-property-y').value = '8';
    control('selection-apply').click();
    assert.deepEqual(ui.document().entities[0].p, [7, 8]);

    ui.load([{ kind: 'xline', p: [5, 6], direction: [1, 0], layer: '0' }]);
    ui.click('select');
    ui.click('all');
    assert.equal(ui.element('mode').textContent, 'XLine properties');
    control('selection-property-x').value = '7';
    control('selection-property-y').value = '8';
    control('selection-property-angle').value = '90';
    control('selection-apply').click();
    const xline = ui.document().entities[0];
    assert.deepEqual(xline.p, [7, 8]);
    assert.ok(Math.abs(xline.direction[0]) < 1e-9);
    assert.ok(Math.abs(xline.direction[1] - 1) < 1e-9);
});

test('double-clicking an annotation opens its dialog', async () => {
    const ui = await browserPort();
    ui.load();
    ui.tool('Datum');
    ui.points([[10, 20]]);
    assert.equal(ui.editor.getViewState().tool, 'Select');
    const canvas = ui.element('canvas');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    const [x, y] = ui.editor.worldToScreen([10, 20]);
    try {
        canvas.events.dblclick({ clientX: x, clientY: y });
        assert.equal(ui.element('symbol-dialog').open, true);
        assert.equal(ui.element('symbol-title').textContent, 'Datum');
        ui.click('symbol-cancel');
    } finally {
        delete canvas.getBoundingClientRect;
    }
});

test('Document manager and Title block live in the Annotations group', async () => {
    const ui = await browserPort();
    const sections = ui.element('drawing-tool-groups').children;
    const annotations = sections.find((section) => section.children[0].textContent === 'Annotations');
    assert.ok(annotations, 'Annotations group');
    const actionIds = annotations.children[1].children
        .filter((button) => button.dataset.action === 'true')
        .map((button) => button.id);
    assert.deepEqual(actionIds, ['sheet-manager', 'sheet-title']);
    ui.click('sheet-manager');
    assert.equal(ui.element('sheet-dialog').open, true);
    ui.element('sheet-dialog').close();
    ui.click('sheet-title');
    assert.equal(ui.element('sheet-dialog').open, true);
    ui.element('sheet-dialog').close();
});

test('new drawings start without a frame', async () => {
    const ui = await browserPort();
    ui.editor.newDrawing();
    assert.doesNotMatch(ui.exportDXF(), /MINICAD_FRAME|MINICAD_SHEETS/);
    ui.load();
});

test('drawing snap buttons and point priorities match MiniCAD', async () => {
    const ui = await browserPort();
    const { createSnapIndex, snapAt, snapButtons } = await import(port + 'snapping/snap-index.js');
    const buttons = ui.element('snap-tools').children;
    assert.deepEqual(
        buttons.map(({ dataset }) => dataset.snap),
        snapButtons.map(([name]) => name),
    );
    const states = () => buttons.slice(0, 7).map(({ attributes }) => attributes['aria-pressed']);
    assert.ok(states().every((state) => state === 'true'));
    buttons.at(-1).onclick();
    assert.ok(states().every((state) => state === 'false'));
    buttons.at(-2).onclick();
    assert.ok(states().every((state) => state === 'true'));
    assert.equal(ui.element('grid').checked, true);

    const geometry = [line([0, 0], [10, 0]), line([3, -5], [3, 5]), { kind: 'point', p: [5, 0] }];
    const index = createSnapIndex(geometry);
    const snap = (point, kinds, gridStep = 0) => snapAt(index, point, 0.75, new Set(kinds), [], gridStep);
    assert.deepEqual(snap([5, 0.2], ['Points', 'Midpoints']), { kind: 'Points', point: [5, 0] });
    assert.deepEqual(snap([5, 0.2], ['Midpoints']), { kind: 'Midpoints', point: [5, 0] });
    assert.equal(snap([5, 0.2], ['Ends']), null);
    assert.deepEqual(snap([3.2, 0.2], ['Intersections']), { kind: 'Intersections', point: [3, 0] });
    assert.deepEqual(snap([7, 0.2], ['Nearest']), { kind: 'Nearest', point: [7, 0] });
    assert.deepEqual(snap([15, -5], ['Grid'], 10), { kind: 'Grid', point: [20, 0] });
    assert.equal(snap([15, -5], ['Grid']), null);
    const ellipseIndex = createSnapIndex([
        { kind: 'ellipse', center: [0, 0], major: [10, 0], ratio: 0.5 },
        line([5, 2], [5, 7]),
    ]);
    const intersection = snapAt(ellipseIndex, [5, 4], 0.75, new Set(['Intersections']), [], 0);
    assert.equal(intersection.kind, 'Intersections');
    assert.ok(Math.abs(intersection.point[1] - (5 * Math.sqrt(3)) / 2) < 1e-10);
    const nearest = snapAt(ellipseIndex, [0, 5.3], 0.75, new Set(['Nearest']), [], 0);
    assert.equal(nearest.kind, 'Nearest');
    assert.ok(Math.hypot(nearest.point[0], nearest.point[1] - 5) < 1e-6);
});

test('drawing units convert input and dimensions without changing the saved DXF units', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    const units = ui.element('drawing-units');
    const choose = (value) => units.onchange({ target: { value } });
    ui.load();
    choose('in');
    assert.ok(Math.abs(Number(ui.element('gridStep').value) * 25.4 - 10) < 1e-10);
    ui.tool('Line');
    ui.points([
        [0, 0],
        [1, 0],
    ]);
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [0, 0],
        [25.4, 0],
    ]);
    ui.tool('Horizontal dimension');
    ui.points([
        [0, 0],
        [1, 0],
        [0.5, 0.5],
    ]);
    const drawing = readDxfDocument(ui.exportDXF());
    assert.equal(drawing.units, 4);
    assert.match(tagValue(drawing.entities[1].tags, 1), /1 in/);
    choose('mm');
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [0, 0],
        [25.4, 0],
    ]);

    ui.load([line([0, 0], [1, 0])]);
    ui.openDXF(ui.exportDXF().replace(/(\$INSUNITS\n70\n)4\n/, (_, header) => header + '1\n'));
    assert.equal(readDxfDocument(ui.exportDXF()).units, 1);
    ui.tool('Line');
    ui.points([
        [0, 25.4],
        [50.8, 25.4],
    ]);
    assert.deepEqual(linePoints(ui.document().entities[1]), [
        [0, 1],
        [2, 1],
    ]);
    assert.equal(readDxfDocument(ui.exportDXF()).units, 1);
});

test('linear dimensions retain their native DXF entities, style and distinct graphics blocks when extended', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    ui.load();
    ui.tool('Horizontal dimension');
    ui.points([
        [0, 0],
        [30, 0],
        [15, 12],
    ]);
    const first = ui.exportDXF();
    ui.openDXF(first);
    const entity = ui.document().entities[0];
    assert.equal(entity.kind, 'dimension');
    assert.equal(entity.height, 5);
    assert.equal(entity.arrowSize, 2.5);
    ui.tool('Vertical dimension');
    ui.points([
        [35, 0],
        [35, 30],
        [45, 15],
    ]);
    const drawing = readDxfDocument(ui.exportDXF());
    assert.deepEqual(
        drawing.entities.map(({ type }) => type),
        ['DIMENSION', 'DIMENSION'],
    );
    assert.deepEqual(
        drawing.entities.map(({ tags }) => tagValue(tags, 2)),
        ['*D1', '*D2'],
    );
    assert.deepEqual([...drawing.blocks.keys()], ['*D1', '*D2']);
    assert.deepEqual(
        drawing.blocks.get('*D2').entities.map(({ type }) => type),
        ['LINE', 'LINE', 'LINE', 'SOLID', 'SOLID', 'MTEXT'],
    );
    assert.equal(drawing.blockTable.entries.length, 2);
});

test('dimension tolerances can be set, edited after reopening and saved as a native DXF inscription', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    const { annotationData } = await import(port + 'document/annotation-data.js');
    const setTolerance = (format, upper, lower) => {
        ui.element('tolerance-format').value = format;
        ui.element('tolerance-upper').value = String(upper);
        ui.element('tolerance-lower').value = String(lower);
        ui.element('tolerance-form').onsubmit({ preventDefault() {} });
        assert.equal(ui.element('tolerance-dialog').open, false, ui.element('tolerance-error').textContent);
    };
    ui.load();
    ui.tool('Horizontal dimension');
    ui.click('tolerance-setup');
    setTolerance('deviations', 0.02, -0.01);
    ui.points([
        [0, 0],
        [30, 0],
        [15, 10],
    ]);
    const first = ui.exportDXF();
    ui.openDXF(first);
    assert.deepEqual(ui.document().entities[0].tolerance, { format: 'deviations', upper: 0.02, lower: -0.01 });
    ui.click('all');
    ui.element('properties')
        .children.find((element) => element.textContent === 'Edit dimension')
        .onclick();
    setTolerance('symmetric', 0.15, 0);
    const changed = readDxfDocument(ui.exportDXF());
    const entity = changed.entities[0];
    assert.equal(entity.type, 'DIMENSION');
    assert.equal(annotationData(entity.tags).parameters.lower, -0.15);
    assert.match(tagValue(entity.tags, 1), /30 ±0\.15/u);
    const block = changed.blocks.get(tagValue(entity.tags, 2));
    assert.ok(block.entities.filter(({ type }) => type === 'LINE').length >= 3);
    assert.match(tagValue(block.entities.at(-1).tags, 1), /30 ±0\.15/u);
});

test('dimension style settings round-trip and edit without rounding the measured geometry', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    const { annotationData } = await import(port + 'document/annotation-data.js');
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    const styleTag = (tags, code) => {
        const start = tags.findIndex(([tag, value]) => tag === 1000 && value.trim() === 'DSTYLE');
        const options = new Map();
        for (let i = start + 2; i < tags.length && tags[i][0] === 1070; i += 2)
            options.set(Number(tags[i][1]), Number(tags[i + 1][1]));
        return options.get(code);
    };
    const setStyle = (values) => {
        for (const [id, value] of Object.entries(values)) {
            const field = ui.element(id);
            if (typeof value === 'boolean') field.checked = value;
            else field.value = String(value);
        }
    };
    const defaults = {
        value: 5,
        'dimension-arrow-size': 2.5,
        'dimension-arrow-width': 2.5 / 3,
        'dimension-extension-offset': 1.25,
        'dimension-extension-overshoot': 2.5,
        'dimension-text-gap': 1.25,
        'dimension-decimals': 2,
        'dimension-trim-zeros': true,
    };
    ui.load();
    ui.tool('Horizontal dimension');
    setStyle({
        value: 6,
        'dimension-arrow-size': 3,
        'dimension-arrow-width': 1,
        'dimension-extension-offset': 2,
        'dimension-extension-overshoot': 3.5,
        'dimension-text-gap': 1.5,
        'dimension-decimals': 3,
        'dimension-trim-zeros': false,
    });
    ui.points([
        [0, 0],
        [30, 0],
        [15, 12],
    ]);
    const entity = ui.document().entities[0];
    assert.equal(entity.height, 6);
    assert.equal(entity.arrowSize, 3);
    assert.equal(entity.arrowWidth, 1);
    assert.equal(entity.extensionOffset, 2);
    assert.equal(entity.extensionOvershoot, 3.5);
    assert.equal(entity.textGap, 1.5);
    assert.equal(entity.decimals, 3);
    assert.equal(entity.trimZeros, false);
    assert.equal(dimensionParts(entity).text.text, '30.000');

    const first = ui.exportDXF();
    const drawing = readDxfDocument(first);
    const tags = drawing.entities[0].tags;
    assert.equal(styleTag(tags, 140), 6);
    assert.equal(styleTag(tags, 41), 3);
    assert.equal(styleTag(tags, 42), 2);
    assert.equal(styleTag(tags, 44), 3.5);
    assert.equal(styleTag(tags, 147), 1.5);
    assert.equal(styleTag(tags, 271), 3);
    assert.equal(styleTag(tags, 78), 0);
    assert.equal(Number(tagValue(tags, 42)), 30, 'measured geometry stays exact');
    const label = drawing.blocks.get(tagValue(tags, 2)).entities.at(-1);
    assert.match(tagValue(label.tags, 1), /30\.000/);
    const parameters = annotationData(tags).parameters;
    assert.equal(parameters.extension_offset, 2);
    assert.equal(parameters.extension_overshoot, 3.5);
    assert.equal(parameters.text_gap, 1.5);
    assert.equal(parameters.trim_zeros, false);

    ui.openDXF(first);
    const reopened = ui.document().entities[0];
    assert.equal(reopened.height, 6);
    assert.equal(reopened.arrowSize, 3);
    assert.equal(reopened.arrowWidth, 1);
    assert.equal(reopened.extensionOffset, 2);
    assert.equal(reopened.extensionOvershoot, 3.5);
    assert.equal(reopened.textGap, 1.5);
    assert.equal(reopened.decimals, 3);
    assert.equal(reopened.trimZeros, false);
    assert.equal(dimensionParts(reopened).text.text, '30.000');

    ui.click('all');
    const findInput = (root, title) => {
        if (root.title === title) return root;
        for (const child of root.children ?? []) {
            const found = findInput(child, title);
            if (found) return found;
        }
        return null;
    };
    const arrowInput = findInput(ui.element('properties'), 'Arrow size');
    assert.ok(arrowInput);
    arrowInput.value = '4';
    arrowInput.onchange();
    assert.equal(ui.document().entities[0].arrowSize, 4);
    const edited = readDxfDocument(ui.exportDXF());
    assert.equal(styleTag(edited.entities[0].tags, 41), 4);
    assert.equal(annotationData(edited.entities[0].tags).parameters.arrow_size, 4);
    assert.equal(Number(tagValue(edited.entities[0].tags, 42)), 30);

    ui.tool('Horizontal dimension');
    setStyle(defaults);
    ui.click('select');
});

test('imported standard dimension overrides are read without losing their style', async () => {
    const { linearDimensionFromDxf, dimensionParts } = await import(port + 'geometry/dimension.js');
    const tags = [
        [0, 'DIMENSION'],
        [70, 32],
        [50, 0],
        [13, 0],
        [23, 0],
        [14, 30],
        [24, 0],
        [10, 15],
        [20, 12],
        [3, 'Standard'],
        [1000, 'DSTYLE'],
        [1002, '{'],
        [1070, 140],
        [1070, 5],
        [1070, 41],
        [1070, 3],
        [1070, 42],
        [1070, 2],
        [1070, 44],
        [1070, 3],
        [1070, 147],
        [1070, 1.5],
        [1070, 271],
        [1070, 3],
        [1070, 78],
        [1070, 0],
        [1002, '}'],
        [1, '<>'],
    ];
    const value = (code) => tags.find(([tag]) => tag === code)?.[1];
    const entity = linearDimensionFromDxf(tags, value);
    assert.ok(entity);
    assert.equal(entity.height, 5);
    assert.equal(entity.arrowSize, 3);
    assert.equal(entity.decimals, 3);
    assert.equal(entity.trimZeros, false);
    assert.equal(entity.extensionOffset, 2);
    assert.equal(entity.extensionOvershoot, 3);
    assert.equal(entity.textGap, 1.5);
    assert.deepEqual(entity.a, [0, 0]);
    assert.deepEqual(entity.b, [30, 0]);
    assert.equal(dimensionParts(entity).measured, 30);
    assert.equal(dimensionParts(entity).text.text, '30.000');
});

test(
    'construction results match the checked-out MiniCAD core',
    {
        skip: !process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON,
    },
    async () => {
        const { Construction } = await import(port + 'geometry/construction.js');
        const cases = construction
            .filter(([command]) => command !== 'Point')
            .map(([command, points]) => [
                command,
                points,
                {
                    value: 5,
                    start_angle: 220,
                    sweep: -95,
                    count: 6,
                    side: -1,
                },
            ]);
        const script = [
            'import json, sys',
            'from app.core.operations.construction import ConstructionParameters, geometry_spec',
            'cases = json.loads(sys.argv[1])',
            'print(json.dumps([geometry_spec(mode, points, ConstructionParameters(**params)) for mode, points, params in cases]))',
        ].join('\n');
        const { stdout } = await promisify(execFile)(
            process.env.CADCAM_MINICAD_PYTHON,
            ['-B', '-c', script, JSON.stringify(cases)],
            {
                cwd: path.resolve(process.env.CADCAM_MINICAD_SOURCE),
            },
        );
        const normalize = (value) =>
            Array.isArray(value) ? value.map(normalize) : typeof value === 'number' ? +value.toFixed(7) : value;
        const expected = JSON.parse(stdout);
        cases.forEach(([mode, points, parameters], index) => {
            assert.deepEqual(
                normalize(
                    Construction.geometry_spec(mode, points, new Construction.ConstructionParameters(parameters)),
                ),
                normalize(expected[index]),
                mode,
            );
        });
    },
);

test(
    'editing, hatch regions, leader and both arrays agree with MiniCAD on reference cases',
    {
        skip: !process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON,
    },
    async () => {
        const [{ Geometry: G }, { hatchRegion }, { leaderParts }, { circularArrayAngles, rectangularArrayOffsets }] =
            await Promise.all(
                ['geometry/geometry.js', 'geometry/hatch-region.js', 'geometry/leader.js', 'geometry/array.js'].map(
                    (file) => import(port + file),
                ),
            );
        const script = [
            'import json',
            'from types import SimpleNamespace as NS',
            'from app.core.geometry.contour_model import Contour, Segment',
            'from app.core.geometry.contours import offset_contour',
            'from app.core.geometry.editing import break_contour, corner_between_lines, corner_connector, join_open_corner, remove_segment_interval, trim_segment_to_segment',
            'from app.core.geometry.regions import region_at_point',
            'from app.core.leaders import leader_geometry',
            'from app.ui.operations.workflow import CommandController',
            'S = Segment',
            'first, cutter = S((0,0),(30,0)), S((10,-10),(10,10))',
            'trimmed = trim_segment_to_segment(first,cutter,(5,0))',
            'cut = remove_segment_interval(first,[cutter,S((20,-10),(20,10))],(15,0))',
            'open_line = Contour(((0,0,0),(30,0,0)),False)',
            'connected = join_open_corner(open_line, Contour(((30,0,0),(30,30,0)),False))',
            'distant = join_open_corner(open_line, Contour(((1000,0,0),(1010,0,0)),False))',
            'corner = lambda fillet: corner_connector(corner_between_lines(first,S((30,0),(30,30)),(5,0),(30,25),5,fillet=fillet))',
            'square = lambda a,b: Contour(((a,a,0),(b,a,0),(b,b,0),(a,b,0)),True)',
            'hatch = region_at_point([*square(0,20).segments(),*square(5,8).segments(),S((10,0),(10,20))],(2,10))',
            'spin = lambda n: NS(value=lambda:n)',
            'fields = NS(rows=spin(2), columns=spin(1), spacing_x=spin(0), spacing_y=spin(10), count=spin(3), sweep=spin(180), x=spin(0), y=spin(0), rotate_items=NS(isChecked=lambda:True))',
            'stub = NS(services=NS(document=lambda:NS(selected={1}),command_parameters=lambda:fields))',
            'point = lambda v:list(v)[:2]',
            'matrix_results = lambda name, p:[point(matrix.transform(p)) for matrix in CommandController.array_matrices(stub,name,[object()])]',
            'segment = lambda part:[part.start,part.end,part.bulge]',
            'print(json.dumps(dict(trim=segment(trimmed),cut=list(map(segment,cut)),broken=[c.vertices for c in break_contour(open_line,0,(10,0))],joined=connected.vertices,distant=distant.vertices,fillet=segment(corner(True)),chamfer=segment(corner(False)),offset=[c.vertices for c in offset_contour(open_line,5)],hatch=sorted(c.signed_area() for c in hatch),leader=leader_geometry((0,0),(15,20),(30,20)),rect=matrix_results("Rectangular Array",(0,0,0)),circle=matrix_results("Circular Array",(10,0,0)))))',
        ].join('\n');
        const { stdout } = await promisify(execFile)(process.env.CADCAM_MINICAD_PYTHON, ['-B', '-c', script], {
            cwd: path.resolve(process.env.CADCAM_MINICAD_SOURCE),
        });
        const { Segment: S, Contour } = G;
        const first = new S([0, 0], [30, 0]);
        const cutter = new S([10, -10], [10, 10]);
        const vertical = new S([30, 0], [30, 30]);
        const openLine = new Contour(
            [
                [0, 0, 0],
                [30, 0, 0],
            ],
            false,
        );
        const segment = ({ start, end, bulge }) => [start, end, bulge];
        const corner = (fillet) =>
            segment(G.corner_connector(G.corner_between_lines(first, vertical, [5, 0], [30, 25], 5, { fillet })));
        const outer = new Contour(square(0, 20).vertices, true);
        const inner = new Contour(square(5, 8).vertices, true);
        const leader = leaderParts([
            [0, 0],
            [15, 20],
            [30, 20],
        ]);
        const observed = {
            trim: segment(G.trim_segment_to_segment(first, cutter, [5, 0])),
            cut: G.remove_segment_interval(first, [cutter, new S([20, -10], [20, 10])], [15, 0]).map(segment),
            broken: G.break_contour(openLine, 0, [10, 0]).map((part) => part.vertices),
            joined: G.join_open_corner(
                openLine,
                new Contour(
                    [
                        [30, 0, 0],
                        [30, 30, 0],
                    ],
                    false,
                ),
            ).vertices,
            distant: G.join_open_corner(
                openLine,
                new Contour(
                    [
                        [1000, 0, 0],
                        [1010, 0, 0],
                    ],
                    false,
                ),
            ).vertices,
            fillet: corner(true),
            chamfer: corner(false),
            offset: G.offset_contour(openLine, 5).map((part) => part.vertices),
            hatch: hatchRegion([...outer.segments(), ...inner.segments(), new S([10, 0], [10, 20])], [2, 10])
                .map((part) => part.signed_area())
                .sort((a, b) => a - b),
            leader: [...leader.lines.map((value) => ['line', value]), ['solid', leader.head]],
            rect: rectangularArrayOffsets(2, 1, 0, 10, 1),
            circle: circularArrayAngles(3, 180, 1).map((angle) => [
                10 * Math.cos(G.radians(angle)),
                10 * Math.sin(G.radians(angle)),
            ]),
        };
        const normalize = (value) =>
            Array.isArray(value) ? value.map(normalize) : typeof value === 'number' ? +value.toFixed(7) || 0 : value;
        for (const [command, result] of Object.entries(JSON.parse(stdout))) {
            assert.deepEqual(normalize(observed[command]), normalize(result), command);
        }
    },
);
