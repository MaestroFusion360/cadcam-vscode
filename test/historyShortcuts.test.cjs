const { test } = require('node:test');
const assert = require('node:assert/strict');

for (const editor of ['drawing', 'scene']) {
    test(editor + ' handles Ctrl+Z/Y in Latin and Russian layouts outside inputs', async (t) => {
        let keydown;
        const calls = [];
        class Input {}
        const canvas = { tagName: 'CANVAS' };
        const field = { value: '', hidden: true, open: false, addEventListener() {} };
        const globals = {
            window: {
                addEventListener(name, fn) {
                    if (name === 'keydown') keydown = fn;
                },
            },
            document: { activeElement: canvas, getElementById: () => field, querySelectorAll: () => [] },
            HTMLInputElement: Input,
            HTMLTextAreaElement: class {},
            HTMLSelectElement: class {},
            HTMLElement: class {},
        };
        for (const [name, value] of Object.entries(globals)) {
            const old = Object.getOwnPropertyDescriptor(globalThis, name);
            t.after(() => {
                if (old) Object.defineProperty(globalThis, name, old);
                else delete globalThis[name];
            });
            globalThis[name] = value;
        }
        if (editor === 'drawing') {
            const { bindKeyboard } = await import('../resources/recipe-editor/drawing-editor/input/keyboard.js');
            bindKeyboard({ store: { travel: (back) => calls.push(back ? 'undo' : 'redo') } });
        } else {
            const { bindSceneEvents } = await import('../resources/recipe-editor/scene-editor/ui/scene-events.js');
            bindSceneEvents({
                state: {},
                actions: {},
                commands: {},
                threeView: {},
                booleanPanel: {},
                history: { undo: () => calls.push('undo'), redo: () => calls.push('redo') },
            });
        }
        function press(key, code, shiftKey = false) {
            let prevented = false;
            keydown({
                key,
                code,
                shiftKey,
                ctrlKey: true,
                target: globals.document.activeElement,
                preventDefault() {
                    prevented = true;
                },
            });
            return prevented;
        }
        assert.ok(press('z', 'KeyZ'));
        assert.ok(press('y', 'KeyY'));
        assert.ok(press('я', 'KeyZ'));
        assert.ok(press('н', 'KeyY'));
        assert.ok(press('Я', 'KeyZ', true));
        globals.document.activeElement = Object.assign(new Input(), { tagName: 'INPUT' });
        assert.equal(press('я', 'KeyZ'), false);
        assert.equal(press('н', 'KeyY'), false);
        assert.deepEqual(calls, ['undo', 'redo', 'undo', 'redo', 'redo']);
    });
}
