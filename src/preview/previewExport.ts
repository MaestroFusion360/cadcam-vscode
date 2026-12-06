export function buildPdf(jpegBytes: Uint8Array, width: number, height: number): Uint8Array {
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
        throw new RangeError('PDF image dimensions must be positive integers.');
    }
    const scale = Math.min(0.75, 14400 / Math.max(width, height));
    const pageWidth = (width * scale).toFixed(3);
    const pageHeight = (height * scale).toFixed(3);
    const paint = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Image Do\nQ\n`;
    const chunks: Uint8Array[] = [];
    const offsets = [0];
    let length = 0;
    function append(value: string | Uint8Array) {
        const bytes = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
        chunks.push(bytes);
        length += bytes.length;
    }
    function object(...body: (string | Uint8Array)[]) {
        const id = offsets.length;
        offsets.push(length);
        append(`${id} 0 obj\n`);
        body.forEach(append);
        append('\nendobj\n');
    }

    append('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    object('<< /Type /Catalog /Pages 2 0 R >>');
    object('<< /Type /Pages /Count 1 /Kids [3 0 R] >>');
    object(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Image 4 0 R >> >> /Contents 5 0 R >>`,
    );
    object(
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`,
        jpegBytes,
        '\nendstream',
    );
    object(`<< /Length ${paint.length} >>\nstream\n${paint}endstream`);
    const xref = length;
    append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
    for (const offset of offsets.slice(1)) append(`${String(offset).padStart(10, '0')} 00000 n \n`);
    append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return Buffer.concat(chunks, length);
}
