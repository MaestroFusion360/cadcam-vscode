function drawingPdf() {
    const firstPage = [
        '0.5 w',
        '100 90 m 213.386 90 l S',
        '100 62 m 100 96 l S',
        '213.386 62 m 213.386 96 l S',
        '100 90 m 107 88.74 l 107 91.26 l h f',
        '213.386 90 m 206.386 88.74 l 206.386 91.26 l h f',
        'BT /F1 8 Tf 152.24 94 Td (40) Tj ET',
        '170 155 m 170 166.046 161.046 175 150 175 c',
        '138.954 175 130 166.046 130 155 c 130 143.954 138.954 135 150 135 c',
        '161.046 135 170 143.954 170 155 c h S',
        'BT /F1 11 Tf 40 270 Td (Bracket drawing) Tj ET',
    ].join('\n');
    const secondPage = 'BT /F1 11 Tf 40 270 Td (Notes on page two) Tj ET';
    const stream = (text) => `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`;
    const page = (content) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 5 0 R >> >> /Contents ${content} 0 R >>`;
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
        page(6),
        page(7),
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        stream(firstPage),
        stream(secondPage),
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = ['0000000000 65535 f \n'];
    for (const [index, object] of objects.entries()) {
        offsets.push(`${String(Buffer.byteLength(pdf)).padStart(10, '0')} 00000 n \n`);
        pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    }
    return Buffer.from(
        `${pdf}xref\n0 ${offsets.length}\n${offsets.join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(pdf)}\n%%EOF\n`,
    );
}

module.exports = { drawingPdf };
