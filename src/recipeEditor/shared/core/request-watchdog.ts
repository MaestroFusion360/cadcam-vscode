// A missing response cannot prove that the host stopped writing/building.
// Warn without unlocking the document or permitting a conflicting transaction.
/** @param {() => void} warn */
export function createRequestWatchdog(warn: () => void, delay = 5 * 60 * 1000) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer: ReturnType<typeof setTimeout> | undefined;
    return (/** @type {boolean} */ busy: boolean) => {
        if (!busy) {
            clearTimeout(timer);
            timer = undefined;
        } else if (timer === undefined) {
            timer = setTimeout(warn, delay);
            // Node tests use the same module and their timers must not hold the process open.
            const handle = timer;
            unrefTestTimer(handle);
        }
    };
}

/** @param {unknown} timer */
function unrefTestTimer(timer: unknown) {
    if (typeof timer === 'object' && timer && 'unref' in timer && typeof timer.unref === 'function') {
        timer.unref();
    }
}
