export function camCheckbox(input: HTMLInputElement): HTMLSpanElement {
    input.type = 'checkbox';
    input.classList.add('cam-checkbox');
    const control = document.createElement('span');
    control.className = 'cam-checkbox-control';
    const mark = document.createElement('span');
    mark.className = 'cam-checkbox-mark';
    mark.setAttribute('aria-hidden', 'true');
    control.append(input, mark);
    return control;
}
