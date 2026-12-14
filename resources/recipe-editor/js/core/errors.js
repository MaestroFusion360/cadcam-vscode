// @ts-check
/** @param {unknown} error */
export function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}

/**
 * @param {() => void} action
 * @param {(error: unknown) => void} onError
 */
export function runSafely(action, onError) {
    try {
        action();
    } catch (error) {
        onError(error);
    }
}
