export {};
const tr = (en: string, ru: string) => (document.documentElement.lang === 'ru' ? ru : en);
const input = document.querySelector<HTMLInputElement>('#file')!;
const pick = document.querySelector<HTMLButtonElement>('#pick')!;
const statusLine = document.querySelector<HTMLElement>('#status')!;
const hint = statusLine.textContent;
const formats = new Set(input.accept.split(','));
function reset() {
    input.value = '';
    pick.disabled = false;
    statusLine.classList.remove('error');
    statusLine.textContent = hint;
}
async function openFile(file?: File) {
    if (!file || pick.disabled) return;
    reset();
    try {
        if (!formats.has(file.name.slice(file.name.lastIndexOf('.')).toLowerCase()))
            throw Error(tr('Unsupported format', 'Формат не поддерживается') + ' · ' + file.name);
        pick.disabled = true;
        statusLine.textContent = tr('Opening', 'Открытие') + ' ' + file.name + '…';
        const response = await fetch('/__dev/upload?name=' + encodeURIComponent(file.name), {
            method: 'POST',
            body: file,
        });
        if (!response.ok) throw Error(await response.text());
        const result = await response.json();
        location.href = '/view/preview?file=' + encodeURIComponent(result.file);
    } catch (error) {
        reset();
        statusLine.classList.add('error');
        statusLine.textContent = error instanceof Error ? error.message : String(error);
    }
}
pick.onclick = () => input.click();
input.onchange = () => openFile(input.files?.[0]);
window.addEventListener('pageshow', reset);
window.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    document.body.classList.add('over');
});
window.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) document.body.classList.remove('over');
});
window.addEventListener('drop', (event) => {
    event.preventDefault();
    document.body.classList.remove('over');
    openFile(event.dataTransfer?.files[0]);
});
