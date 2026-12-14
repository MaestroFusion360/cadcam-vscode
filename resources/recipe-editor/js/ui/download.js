// @ts-check
/**
 * @param {string} name
 * @param {BlobPart} data
 */
export function download(name, data, type = 'text/plain') {
    const anchor = document.createElement('a');
    const url = URL.createObjectURL(new Blob([data], { type }));
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 500);
}
