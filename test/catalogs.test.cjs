const assert = require('node:assert/strict');
const { test } = require('node:test');
const { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { cleanStaleCatalogs } = require('../scripts/clean-stale-catalogs.cjs');

function makeCatalog(file) {
    mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    try {
        db.exec('CREATE TABLE tech_meta(version INTEGER, revision INTEGER); INSERT INTO tech_meta VALUES(3,0)');
    } finally {
        db.close();
    }
}

test('build cleanup removes stale technology catalogs and keeps canonical and unrelated databases', (t) => {
    const root = mkdtempSync(path.join(tmpdir(), 'cadcam-catalog-cleanup-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const appData = path.join(root, 'Roaming');
    const home = path.join(root, 'home');
    const repo = path.join(root, 'repo');
    const storage = path.join(appData, 'Code', 'User', 'globalStorage', 'maestrofusion360.cadcam-vscode');
    const profileCatalog = path.join(storage, 'catalog.sqlite3');
    const profileScenarios = path.join(storage, 'scenarios.sqlite3');
    const legacyWorkspace = path.join(repo, '.cadcam', 'scenarios.sqlite3');
    const tmpCatalog = path.join(repo, 'tmp', 'review', 'copy.sqlite3');
    const canonical = path.join(repo, 'technology', 'catalog.sqlite3');
    const unrelated = path.join(repo, 'tmp', 'unrelated.sqlite3');
    const ignored = path.join(root, 'other.sqlite3');
    makeCatalog(profileCatalog);
    makeCatalog(profileScenarios);
    makeCatalog(legacyWorkspace);
    makeCatalog(tmpCatalog);
    makeCatalog(canonical);
    makeCatalog(ignored);
    writeFileSync(profileCatalog + '-wal', 'stale');
    writeFileSync(tmpCatalog + '-journal', 'stale');
    mkdirSync(path.dirname(unrelated), { recursive: true });
    const db = new DatabaseSync(unrelated);
    try {
        db.exec('CREATE TABLE other(x)');
    } finally {
        db.close();
    }

    const deleted = cleanStaleCatalogs({ platform: 'win32', env: { APPDATA: appData }, home, repoRoot: repo });

    for (const file of [
        profileCatalog,
        profileCatalog + '-wal',
        profileScenarios,
        legacyWorkspace,
        tmpCatalog,
        tmpCatalog + '-journal',
    ]) {
        assert.equal(existsSync(file), false, file);
        assert.ok(deleted.includes(file), file);
    }
    assert.equal(existsSync(canonical), true);
    assert.equal(existsSync(unrelated), true);
    assert.equal(existsSync(ignored), true);
    assert.deepEqual(cleanStaleCatalogs({ platform: 'win32', env: { APPDATA: appData }, home, repoRoot: repo }), []);
});
