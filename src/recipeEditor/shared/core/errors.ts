/** @param {unknown} error */
export function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

/**
 * @param {() => void} action
 * @param {(error: unknown) => void} onError
 */
export function runSafely(action: () => void, onError: (error: unknown) => void) {
    try {
        action();
    } catch (error) {
        onError(error);
    }
}
