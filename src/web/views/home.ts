import { language, version } from '../configuration';
import { loadOut } from '../vscodeShim';
import { clientFile } from '../assets';
export function chooser() {
    const ru = language.startsWith('ru');
    const tr = (en: string, value: string) => (ru ? value : en);
    const { previewExtensions } = loadOut('preview/editor/previewFormats.js');
    const accept = previewExtensions.map((ext: string) => '.' + ext).join(',');
    const icons: Record<string, string> = {
        open: 'M2 17V4h6l2 3h11v3M2 19l3-9h17l-3 9H2Z',
        drawing: 'M4 8v12h12M3 4h17v17M7 17l1-4 8-8 3 3-8 8-4 1ZM14 7l3 3',
        scene: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10',
        tool: 'M8 2h8v10H8V2ZM9 12v10h6V12M9 17l6-4M9 21l6-4',
        rates: 'M3 5h7m4 0h7M3 12h12m4 0h2M3 19h3m4 0h11M10 3h4v4h-4ZM15 10h4v4h-4ZM6 17h4v4H6Z',
        program: 'm8 7-5 5 5 5m8-10 5 5-5 5m-2-14-4 18',
        cam: 'M3 18V6h18v12H3Zm4-4 3-5 4 6 3-5',
        pdf: 'M5 2h9l5 5v15H5ZM14 2v6h5M8 12h8M8 16h6',
    };
    const icon = (key: string) =>
        `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons[key]}"/></svg>`;
    const action = (view: string, glyph: string, title: string) => `<a href="/view/${view}">${icon(glyph)}${title}</a>`;
    const examples = [
        ['plate.dxf', 'drawing', tr('Drawing', 'Чертёж')],
        ['plate.pdf', 'pdf', tr('Document', 'Документ')],
        ['fusion_sample.step', 'scene', tr('3D model', '3D-модель')],
        ['fusion_sample.cnc', 'cam', tr('CAM project', 'Проект CAM')],
        ['fanuc-mill.nc', 'program', tr('NC program', 'УП Fanuc')],
    ];
    const files = examples.map(([file, glyph, description]) => {
        const url = '/view/preview?file=' + encodeURIComponent('examples/' + file);
        return `<a class="file" href="${url}">${icon(glyph)}<span>${file}</span><small>${description}</small></a>`;
    });
    const hint = tr('Drop a file anywhere in this window', 'Перетащите файл в любую часть окна');
    const fields: Record<string, string> = {
        lang: ru ? 'ru' : 'en',
        css: clientFile('home.css'),
        version: version,
        openIcon: icon('open'),
        openLabel: tr('Open file…', 'Открыть файл…'),
        accept: accept,
        editors: tr('Editors', 'Редакторы'),
        drawing: action('drawing', 'drawing', tr('Drawing editor', 'Редактор чертежей')),
        scene: action('scene', 'scene', tr('3D scene editor', 'Редактор 3D-сцен')),
        libraries: tr('Libraries', 'Справочники'),
        tools: action('tool-library', 'tool', tr('Tool library', 'Библиотека инструментов')),
        rates: action('cutting', 'rates', tr('Materials and cutting data', 'Материалы и режимы резания')),
        examples: tr('Examples', 'Примеры'),
        files: files.join(''),
        hint: hint,
        script: clientFile('home.js'),
    };
    return clientFile('home.html').replace(/\{\{(\w+)\}\}/g, (_, name: string) => fields[name]);
}
