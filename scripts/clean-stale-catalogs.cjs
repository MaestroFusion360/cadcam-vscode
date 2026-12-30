const { existsSync, readFileSync, readdirSync, rmSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PRODUCTS = ['Code', 'Code - Insiders', 'Code - Exploration', 'VSCodium', 'Cursor', 'Windsurf'];
const SERVERS = ['.vscode-server', '.vscode-server-insiders', '.cursor-server', '.windsurf-server'];
const DATABASES = ['catalog.sqlite3', 'scenarios.sqlite3'];
const SIDECARS = ['', '-wal', '-shm', '-journal'];
const SCAN_DIRS = ['.cadcam', 'tmp', '.vscode-test'];

function technologyCatalog(file) {
    let db;
    try {
        db = new DatabaseSync(file, { readOnly: true });
        return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tech_meta'").get());
    } catch {
        try {
            return readFileSync(file).includes('tech_meta');
        } catch {
            return false;
        }
    } finally {
        try {
            db?.close();
        } catch {
            // The catalog may be unreadable while a stale journal is present.
        }
    }
}

function storageDirectories({ platform, env, home, manifest }) {
    const id = `${manifest.publisher}.${manifest.name}`;
    const extensionIds = [...new Set([id.toLowerCase(), id])];
    const bases = [];
    if (platform === 'win32') bases.push(env.APPDATA || path.join(home, 'AppData', 'Roaming'));
    else if (platform === 'darwin') bases.push(path.join(home, 'Library', 'Application Support'));
    else bases.push(env.XDG_CONFIG_HOME || path.join(home, '.config'));
    const directories = [];
    for (const base of bases) {
        for (const product of PRODUCTS) {
            for (const id of extensionIds) directories.push(path.join(base, product, 'User', 'globalStorage', id));
        }
    }
    for (const server of SERVERS) {
        for (const id of extensionIds) directories.push(path.join(home, server, 'data', 'User', 'globalStorage', id));
    }
    return directories;
}

function cleanStaleCatalogs(options = {}) {
    const platform = options.platform ?? process.platform;
    const env = options.env ?? process.env;
    const home = options.home ?? homedir();
    const repoRoot = options.repoRoot ?? path.resolve(__dirname, '..');
    const manifest = options.manifest ?? require('../package.json');
    const canonical = path.resolve(repoRoot, 'technology', 'catalog.sqlite3');
    const key = (file) => (platform === 'win32' || platform === 'darwin' ? file.toLowerCase() : file);
    const seen = new Set();
    const deleted = [];

    function remove(file) {
        for (const suffix of SIDECARS) {
            const candidate = file + suffix;
            const candidateKey = key(candidate);
            if (seen.has(candidateKey) || !existsSync(candidate)) continue;
            seen.add(candidateKey);
            rmSync(candidate, { force: true });
            deleted.push(candidate);
        }
    }

    const known = new Set();
    for (const directory of storageDirectories({ platform, env, home, manifest })) {
        for (const name of DATABASES) known.add(path.join(directory, name));
    }
    for (const name of DATABASES) known.add(path.join(repoRoot, '.cadcam', name));
    for (const file of known) if (key(path.resolve(file)) !== key(canonical)) remove(file);

    function scan(directory) {
        let entries;
        try {
            entries = readdirSync(directory, { withFileTypes: true });
        } catch (error) {
            if (error.code === 'ENOENT') return;
            throw error;
        }
        for (const entry of entries) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                scan(file);
            } else if (
                entry.isFile() &&
                /\.(sqlite3?|db)$/i.test(entry.name) &&
                key(path.resolve(file)) !== key(canonical) &&
                technologyCatalog(file)
            ) {
                remove(file);
            }
        }
    }
    for (const directory of SCAN_DIRS) scan(path.join(repoRoot, directory));
    return deleted;
}

if (require.main === module) {
    const deleted = cleanStaleCatalogs();
    if (deleted.length) {
        console.log(`Removed stale technology database files (${deleted.length}):`);
        for (const file of deleted) console.log('  ' + file);
    } else {
        console.log('No stale technology databases found.');
    }
}

module.exports = { cleanStaleCatalogs };
