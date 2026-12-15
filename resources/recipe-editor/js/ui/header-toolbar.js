// @ts-check
import { measureIcon } from './measure-icon.js';
import { element } from '../core/dom.js';
import { addControlIcon } from './control-icons.js';
import { transformIcons } from './transform-icons.js';

const DRAWING_TOOLS = [
    { id: 'new', icon: 'file-plus', title: 'New drawing' },
    { id: 'open', icon: 'folder-open', title: 'Open JSON or DXF' },
    { id: 'save', icon: 'save', title: 'Save editable JSON' },
    { id: 'export', icon: 'file-down', title: 'Export DXF', text: 'DXF' },
    { id: 'undo', icon: 'undo-2', title: 'Undo' },
    { id: 'redo', icon: 'redo-2', title: 'Redo' },
    { id: 'select', icon: 'cursor', title: 'Select', mode: 'Select' },
    { id: 'all', icon: 'select_all', title: 'Select all' },
    { id: 'none', icon: 'deselect_all', title: 'Clear selection' },
    { id: 'copySel', icon: 'copy', title: 'Copy selected' },
    { id: 'pasteSel', icon: 'clipboard-paste', title: 'Paste' },
    { id: 'fit', icon: 'zoom_auto', title: 'Fit drawing' },
];

const SCENE_FILE_TOOLS = [
    { id: 'new', icon: 'file-plus', title: 'New scene' },
    { id: 'open', icon: 'folder-open', title: 'Open 3D scene or model' },
    { id: 'import-model', icon: 'file-down', title: 'Import STEP or STL' },
    { id: 'save', icon: 'save', title: 'Save recipe' },
];

const SCENE_SELECTION_TOOLS = [
    { id: 'select', icon: 'cursor', title: 'Select', pressed: true, className: 'tool active' },
    { id: 'all', icon: 'select_all', title: 'Select all' },
    { id: 'none', icon: 'deselect_all', title: 'Clear selection' },
    { id: 'copySel', icon: 'copy', title: 'Copy selected' },
    { id: 'pasteSel', icon: 'clipboard-paste', title: 'Paste' },
    { id: 'fit', icon: 'zoom_auto', title: 'Fit (F)', ariaTitle: 'Fit' },
];

const SCENE_HISTORY_TOOLS = [
    { id: 'undo', icon: 'undo-2', title: 'Undo (Ctrl+Z)', ariaTitle: 'Undo' },
    { id: 'redo', icon: 'redo-2', title: 'Redo (Ctrl+Y)', ariaTitle: 'Redo' },
    { id: 'delete', icon: 'delete', title: 'Delete selected (Del)', ariaTitle: 'Delete' },
];

const SCENE_TRANSFORM_TOOLS = [
    { id: 'body-move', operation: 'position', icon: 'move_copy', title: 'Move' },
    { id: 'body-rotate', operation: 'rotate', icon: 'rotate', title: 'Rotate' },
    { id: 'body-scale', operation: 'scale', icon: 'scale', title: 'Scale' },
    { id: 'body-mirror', operation: 'mirror', icon: 'mirror', title: 'Mirror' },
];

function button(spec, scene, translate, icons) {
    const node = document.createElement('button');
    node.id = spec.id;
    node.title = translate(spec.title);
    if (scene) {
        node.type = 'button';
        node.className = spec.className ?? 'tool';
        node.setAttribute('aria-label', translate(spec.ariaTitle ?? spec.title));
        node.dataset.i18nTitle = spec.title;
        node.dataset.i18nAria = spec.ariaTitle ?? spec.title;
        if (spec.pressed) node.setAttribute('aria-pressed', 'true');
    }
    if (spec.mode) node.dataset.mode = spec.mode;
    if (spec.text) node.textContent = spec.text;
    addControlIcon(node, spec.icon, icons);
    return node;
}

export function renderDrawingHeaderTools(translate = (key) => key) {
    const container = element('recipe-tools');
    for (const spec of DRAWING_TOOLS) container.append(button(spec, false, translate));
}

export function renderSceneHeaderTools(translate = (key) => key) {
    for (const spec of SCENE_FILE_TOOLS) element('file-tools').append(button(spec, true, translate));
    for (const spec of SCENE_SELECTION_TOOLS) element('selection-tools').append(button(spec, true, translate));
    element('selection-tools').append(
        button({ id: 'measure', icon: 'measure', title: 'Measure' }, true, translate, { measure: measureIcon }),
    );
    for (const spec of SCENE_HISTORY_TOOLS) element('history-tools').append(button(spec, true, translate));
    for (const spec of SCENE_TRANSFORM_TOOLS) {
        const node = button(spec, true, translate, transformIcons);
        node.dataset.bodyTransform = spec.operation;
        element('transform-tools').append(node);
    }
}
