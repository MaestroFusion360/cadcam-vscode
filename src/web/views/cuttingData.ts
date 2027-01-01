import { databases } from '../launchers';
import { root, catalogFile, devDir, managed } from '../configuration';
import { type Session } from '../sessions';
import { Uri, shim, loadOut, panels } from '../vscodeShim';
export async function createCutting(sessionState: Session) {
    const { CuttingDataStore } = loadOut('technology/cuttingDatabase.js');
    const { registerCuttingPanel } = loadOut('technology/cuttingPanel.js');
    const selected = databases?.technology;
    if (managed && !selected) throw Error('Missing VS Code catalog path.');
    const store = selected ? new CuttingDataStore(selected.file, selected.managed) : new CuttingDataStore(catalogFile);
    const context = {
        extensionUri: Uri.file(root),
        globalStorageUri: Uri.file(devDir),
        subscriptions: [],
    };
    shim.__commands.clear();
    shim.__pendingSession = sessionState;
    registerCuttingPanel(
        context,
        () => store,
        () => {
            if (selected?.file !== databases?.technology.file || selected?.managed !== databases?.technology.managed)
                throw Error('Catalog changed. Reload this page.');
        },
    );
    await shim.__commands.get('cadcam.cuttingData')!();
    shim.__pendingSession = undefined;
    const created = [...panels].at(-1)!;
    sessionState.panel = created;
    return created.webview.html;
}
