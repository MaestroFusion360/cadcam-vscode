/**
 * @param {string} name
 * @param {BlobPart} data
 */
export function download(name: string, data: BlobPart, type = 'text/plain') {
    const anchor = document.createElement('a');
    const url = URL.createObjectURL(new Blob([data], { type }));
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 500);
}
