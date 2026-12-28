import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { nativeCommand } from './nativeCommands';
import { t } from './localization';

const manifestText: Record<string, string> = JSON.parse(
    readFileSync(path.join(__dirname, '../package.nls.json'), 'utf8'),
);

const nativeTitles: Record<string, string> = {
    'minicad.inspect': t('Inspect Drawing'),
    'minicad.render': t('Render Drawing'),
    'minicad.3d.stats': t('3D Properties'),
    'minicad.3d.topology': t('3D Topology'),
    'minicad.3d.select': t('Select 3D Elements'),
    'minicad.3d.measure': t('Measure 3D Model'),
    'minicad.3d.apply': t('Export 3D Scene'),
    'minicad.3d.to-cam': t('Insert 3D Reference'),
    'minicad.dimension': t('Dimension Drawing'),
    'minicad.cad.apply': t('Apply CAD Recipe'),
    'minicad.cad.fasteners': t('Standard Fasteners'),
    'minicad.cad.validate': t('Validate CAD Recipe'),
    'minicad.cam.list': t('Project CAM Data'),
    'minicad.cam.validate': t('Validate CAM Recipe'),
    'minicad.cam.generate': t('Generate Toolpaths'),
    'minicad.cam.regenerate': t('Recalculate Toolpaths'),
    'minicad.cam.postprocess': t('Postprocess Operations'),
    'minicad.cam.stock-removal': t('Calculate Remaining Stock'),
    'minicad.cam.export-excel': t('Export CAM to Excel'),
    'minicad.cam.edit': t('Edit CAM Operations'),
    'minicad.cam.copy': t('Copy CAM Operations'),
    'minicad.cam.delete': t('Delete CAM Operations'),
    'minicad.cam.reorder': t('Reorder CAM Operations'),
    'minicad.cam.library.list': t('Tool Library'),
    'minicad.cam.library.save': t('Save Library Tool'),
    'minicad.cam.library.save-project': t('Save Project Tool to Library'),
    'minicad.cam.library.copy': t('Copy Library Tool'),
    'minicad.cam.library.delete': t('Delete Library Tool'),
    'minicad.cam.library.import': t('Import Tool Library'),
    'minicad.cam.library.export': t('Export Tool Library'),
    'minicad.cam.library.use': t('Use Library Tool'),
    'minicad.batch': t('Batch CAD Processing'),
    'minicad.3d.extrude': t('Extrude Profiles'),
    'minicad.3d.revolve': t('Revolve Profiles'),
    'egp.parse': t('Parse NC Program'),
    'egp.trace': t('Trace NC Program'),
    'egp.analyze': t('Analyze NC Program'),
    'egp.export': t('Export NC Program'),
    'egp.catalog': t('EGP Resources'),
    'egp.simulate': t('Simulate NC Program'),
    'egp.batch': t('Batch NC Analysis'),
    'egp.batch-export': t('Batch NC Export'),
};

export function commandText(id: string) {
    const native = nativeCommand(id);
    return {
        title: t(manifestText[`command.${id}.title`] ?? nativeTitles[id] ?? id),
        description: t(manifestText[`command.${id}.description`] ?? native?.description ?? ''),
    };
}
