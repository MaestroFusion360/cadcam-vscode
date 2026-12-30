// EGP motion styles: rapid, linear, circular. Keep lexical styling separate from execution.
const words =
    /\b(?:CYCL\s+(?:DEF|CALL)|CYCLE\d+|MCALL|HOLES[12]|POCKET[1-4]|IF|THEN|ELSE|ENDIF|WHILE|ENDWHILE|DO|END|GOTO[BF]?|LBL|CALL|FN|FOR|ENDFOR|BEGIN|PGM|TOOL|FMAX)\b|#[\d]+|(?:Q[LR]?|R)\d+|[A-Z_][A-Z_]+|[A-Z]\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+|#\d+|Q[LR]?\d+)|[LCT]\b/;
const common = /"(?:""|[^"])*"|;.*/;
const tokens = new RegExp([common.source, /\([^)]*(?:\)|$)/.source, words.source].join('|'), 'gi');
const sinumerikTokens = new RegExp(
    [common.source, words.source, /[+-]?(?:\d+(?:\.\d*)?|\.\d+)/.source].join('|'),
    'gi',
);

export function ncTokens(line: string, dialect: string, previous: number) {
    const ranges: number[][] = [];
    const h = dialect === 'h';
    const native = dialect === 'mpf' || dialect === 'spf';
    // In MPF/SPF parentheses delimit expressions and cycle arguments.
    const parts = [...line.matchAll(native ? sinumerikTokens : tokens)];
    let motion = previous;
    const rapid = h && parts.some((match) => match[0].toUpperCase() === 'FMAX');
    for (const part of parts) {
        const word = part[0].replace(/\s/g, '').toUpperCase();
        if (/^G0*[0-3]$/.test(word)) motion = Math.min(2, Number(word.slice(1)));
        if (h && /^(L|LP)$/.test(word)) motion = rapid ? 0 : 1;
        if (h && /^(CC|CR|CP|CT|C)$/.test(word)) motion = 2;
    }
    for (const part of parts) {
        const word = part[0].replace(/\s/g, '').toUpperCase();
        let kind: number;
        if (word.startsWith('"')) continue;
        if (word.startsWith(';') || word.startsWith('(')) kind = 3;
        else if (/^G0*[0-3]$|^[XYZABCUVWIJK][+\-.0-9#Q]/.test(word) || (h && /^(L|LP|CC|CR|CP|CT|C|FMAX)$/.test(word)))
            kind = motion;
        else if (/^(#|Q[LR]?\d)/.test(word) || (native && /^R\d/.test(word))) kind = 4;
        else if (/^(CYCL|MCALL|POCKET|HOLES|G0*[78]\d$)/.test(word)) kind = 5;
        else if (/^[GMSTFHDPRN]\d/.test(word)) kind = 6;
        else kind = 7;
        ranges.push([kind, part.index, part.index + part[0].length]);
    }
    return { motion, ranges };
}
