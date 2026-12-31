const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { bundledCatalog, initializeCatalog, checkCatalog } = require('../out/technology/catalogFile');
const { CuttingDataStore } = require('../out/technology/cuttingDatabase');

function fixture(t) {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'cadcam-catalog-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

// Probe independently so errors in initializeCatalog never select the test double.
function supportsHardLinks(root) {
    if (process.platform !== 'win32') return true;
    const source = path.join(root, 'probe');
    const target = path.join(root, 'probe-link');
    fs.writeFileSync(source, '');
    try {
        fs.linkSync(source, target);
        return true;
    } catch (error) {
        if (error.code !== 'EPERM') throw error;
        return false;
    } finally {
        fs.rmSync(target, { force: true });
        fs.unlinkSync(source);
    }
}

function publicationFixture(t, beforeLink) {
    const root = fixture(t);
    let link = fs.linkSync;
    if (!supportsHardLinks(root)) {
        t.diagnostic('Windows denies hard links. Testing exclusive publication using COPYFILE_EXCL.');
        link = (from, to) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    }
    const publish = t.mock.method(fs, 'linkSync', (temp, target) => {
        assert.equal(path.dirname(temp), path.dirname(target));
        assert.equal(fs.existsSync(temp), true);
        beforeLink?.(temp, target);
        link(temp, target);
    });
    return { root, publish };
}

test('native catalog publication respects filesystem permissions and cleans up staging files', (t) => {
    const root = fixture(t);
    const file = path.join(root, 'catalog.sqlite3');
    if (supportsHardLinks(root)) {
        initializeCatalog(file);
        assert.deepEqual(fs.readFileSync(file), fs.readFileSync(bundledCatalog));
        assert.deepEqual(fs.readdirSync(root), ['catalog.sqlite3']);
    } else {
        assert.throws(() => initializeCatalog(file), { code: 'EPERM', syscall: 'link', dest: file });
        assert.deepEqual(fs.readdirSync(root), []);
        // Existing catalogs must still open on a filesystem that denies new links.
        fs.copyFileSync(bundledCatalog, file, fs.constants.COPYFILE_EXCL);
        initializeCatalog(file);
    }
    checkCatalog(file);
});

function makeOldCatalog(file, version) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    try {
        db.exec(
            "CREATE TABLE scenarios(id TEXT PRIMARY KEY, definition TEXT); INSERT INTO scenarios VALUES('local', '{}')",
        );
        if (version !== undefined) {
            db.exec('CREATE TABLE tech_meta(version INTEGER, revision INTEGER)');
            db.prepare('INSERT INTO tech_meta VALUES(?,0)').run(version);
        }
    } finally {
        db.close();
    }
}

function unsupported(file) {
    return (error) =>
        error instanceof Error &&
        error.message.includes('Unsupported technology schema') &&
        error.message.includes(file) &&
        error.message.includes('Rename the file manually');
}

test('first use publishes a complete bundled catalog and never overwrites an existing file', (t) => {
    const bundled = fs.readFileSync(bundledCatalog);
    const { root, publish } = publicationFixture(t, (temp, target) => {
        assert.equal(target, file);
        assert.equal(fs.existsSync(target), false);
        assert.deepEqual(fs.readFileSync(temp), bundled);
    });
    const file = path.join(root, 'profile', 'catalog.sqlite3');

    initializeCatalog(file);
    assert.equal(publish.mock.callCount(), 1);
    assert.deepEqual(fs.readFileSync(file), bundled);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['catalog.sqlite3']);
    checkCatalog(file);

    const db = new DatabaseSync(file);
    try {
        db.exec('UPDATE tech_meta SET revision=revision+1');
    } finally {
        db.close();
    }
    const edited = fs.readFileSync(file);
    initializeCatalog(file);
    assert.equal(publish.mock.callCount(), 1);
    assert.deepEqual(fs.readFileSync(file), edited);
});

test('first use ignores old profile and workspace scenario databases', (t) => {
    const { root } = publicationFixture(t);
    const profileScenarios = path.join(root, 'profile', 'scenarios.sqlite3');
    const workspaceScenarios = path.join(root, 'workspace', '.cadcam', 'scenarios.sqlite3');
    makeOldCatalog(profileScenarios, 2);
    makeOldCatalog(workspaceScenarios, 1);
    const profile = fs.readFileSync(profileScenarios);
    const workspace = fs.readFileSync(workspaceScenarios);
    const file = path.join(root, 'profile', 'catalog.sqlite3');

    initializeCatalog(file);

    assert.deepEqual(fs.readFileSync(file), fs.readFileSync(bundledCatalog));
    assert.deepEqual(fs.readFileSync(profileScenarios), profile);
    assert.deepEqual(fs.readFileSync(workspaceScenarios), workspace);
});

test('a concurrent EEXIST leaves the winning catalog intact and removes the temporary file', (t) => {
    const winner = Buffer.from('published by another process');
    const { root, publish } = publicationFixture(t, (temp, target) => {
        fs.writeFileSync(target, winner, { flag: 'wx' });
    });
    const file = path.join(root, 'catalog.sqlite3');

    initializeCatalog(file);

    assert.equal(publish.mock.callCount(), 1);
    assert.equal(publish.mock.calls[0].error.code, 'EEXIST');
    assert.deepEqual(fs.readFileSync(file), winner);
    assert.deepEqual(fs.readdirSync(root), ['catalog.sqlite3']);
});

test('failed publication does not leave a partial catalog', (t) => {
    const root = fixture(t);
    const file = path.join(root, 'catalog.sqlite3');
    const failure = Object.assign(new Error('Cannot create hard link'), { code: 'EPERM' });
    t.mock.method(fs, 'linkSync', () => {
        throw failure;
    });

    assert.throws(
        () => initializeCatalog(file),
        (error) => error === failure,
    );
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(fs.readdirSync(root), []);
});

test('old schemas are rejected with their path and manual rename guidance, without changing the files', (t) => {
    const { root } = publicationFixture(t);
    for (const version of [1, 2, undefined]) {
        const file = path.join(root, String(version), 'catalog.sqlite3');
        makeOldCatalog(file, version);
        const original = fs.readFileSync(file);

        initializeCatalog(file);
        assert.throws(() => checkCatalog(file), unsupported(file));
        assert.throws(() => new CuttingDataStore(file).state(), unsupported(file));
        assert.throws(() => new CuttingDataStore(file, false).state(), unsupported(file));
        const destination = path.join(path.dirname(file), 'export.sqlite3');
        assert.throws(() => new CuttingDataStore(file).exportCopy(destination), unsupported(file));
        assert.equal(fs.existsSync(destination), false);
        assert.deepEqual(fs.readFileSync(file), original);

        const backup = file + '.old';
        fs.renameSync(file, backup);
        initializeCatalog(file);
        checkCatalog(file);
        assert.deepEqual(fs.readFileSync(file), fs.readFileSync(bundledCatalog));
        assert.deepEqual(fs.readFileSync(backup), original);
    }
});

test('an absent explicitly configured catalog is not created by the managed profile initializer', (t) => {
    const root = fixture(t);
    const file = path.join(root, 'custom.sqlite3');
    assert.throws(() => new CuttingDataStore(file, false).state(), /Missing technology database/);
    assert.equal(fs.existsSync(file), false);
});
