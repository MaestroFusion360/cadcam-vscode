// Node exposes localStorage only with an experimental backing file and warns
// whenever browser-facing webview modules touch it. Tests use an in-memory
// Storage instead; individual tests can still replace this global with a mock.
class MemoryStorage {
    #items = new Map();

    get length() {
        return this.#items.size;
    }

    clear() {
        this.#items.clear();
    }

    getItem(key) {
        const value = this.#items.get(String(key));
        return value === undefined ? null : value;
    }

    key(index) {
        return [...this.#items.keys()][Number(index)] ?? null;
    }

    removeItem(key) {
        this.#items.delete(String(key));
    }

    setItem(key, value) {
        this.#items.set(String(key), String(value));
    }
}

Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: new MemoryStorage(),
});
