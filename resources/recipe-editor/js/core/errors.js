export function runSafely(action, onError) {
    try {
        action();
    } catch (error) {
        onError(error);
    }
}
