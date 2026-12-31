import * as path from 'node:path';

export const optionalPreviewExtensions = ['h', 'iso'];
export const previewExtensions = [
    'dxf',
    'dwg',
    'cnc',
    'step',
    'stp',
    'stl',
    'pdf',
    'nc',
    'mpf',
    'spf',
    'ptp',
    'tap',
    'gcode',
    ...optionalPreviewExtensions,
];

export type PreviewFormat = 'drawing' | 'step' | 'stl' | 'pdf' | 'nc';

// A .cnc file is always a MiniCAD project. NC programs use the NC extensions.
export function previewFormat(file: string): PreviewFormat {
    const extension = path.extname(file).slice(1).toLowerCase();
    if (extension === 'dxf' || extension === 'dwg' || extension === 'cnc') return 'drawing';
    if (extension === 'step' || extension === 'stp') return 'step';
    if (extension === 'stl') return 'stl';
    if (extension === 'pdf') return 'pdf';
    return 'nc';
}

export function isOptionalPreview(file: string) {
    return optionalPreviewExtensions.includes(path.extname(file).slice(1).toLowerCase());
}

export function isPreviewExtension(file: string) {
    return previewExtensions.includes(path.extname(file).slice(1).toLowerCase());
}

export const viewType = 'cadcam.engineeringPreview';
export const ncViewType = 'cadcam.engineeringNcPreview';

export function previewViewType(file: string) {
    return isOptionalPreview(file) ? ncViewType : viewType;
}
