import { t } from '../core/localization';

export type ParameterValue = number | boolean | string;

/** A bounded, numeric-only grammar. Comparisons are allowed only at the root of a constraint. */
export function evaluateExpression(
    source: string,
    values: Readonly<Record<string, ParameterValue>>,
    constraint = false,
): number | boolean {
    const invalid = () => new Error(t('Invalid template expression: {0}', source.slice(0, 256)));
    if (!source.trim() || source.length > 256) throw invalid();
    const tokens = source.match(
        /\s+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_][A-Za-z0-9_]*|<=|>=|[+*/(),<>-]|./g,
    );
    if (!tokens) throw invalid();
    const parts = tokens.filter((token) => !/^\s+$/.test(token));
    let pos = 0;
    const peek = () => parts[pos];
    const take = (token: string) => {
        if (peek() !== token) return false;
        pos++;
        return true;
    };
    const finite = (value: number) => {
        if (!Number.isFinite(value)) throw invalid();
        return value;
    };
    function atom(depth: number): number {
        if (depth > 24) throw invalid();
        if (take('-')) return finite(-atom(depth + 1));
        if (take('(')) {
            const value = sum(depth + 1);
            if (!take(')')) throw invalid();
            return value;
        }
        const token = parts[pos++];
        if (!token) throw invalid();
        if (/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) return finite(Number(token));
        if (['min', 'max', 'abs'].includes(token) && take('(')) {
            const first = sum(depth + 1);
            if (token === 'abs') {
                if (!take(')')) throw invalid();
                return Math.abs(first);
            }
            if (!take(',')) throw invalid();
            const second = sum(depth + 1);
            if (!take(')')) throw invalid();
            return token === 'min' ? Math.min(first, second) : Math.max(first, second);
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(token) && Object.hasOwn(values, token)) {
            const value = values[token];
            if (typeof value === 'number') return finite(value);
        }
        throw invalid();
    }
    function product(depth: number): number {
        let value = atom(depth);
        while (peek() === '*' || peek() === '/') {
            const op = parts[pos++];
            const next = atom(depth);
            if (op === '/' && next === 0) throw new Error(t('Division by zero in template expression.'));
            value = finite(op === '*' ? value * next : value / next);
        }
        return value;
    }
    function sum(depth: number): number {
        let value = product(depth);
        while (peek() === '+' || peek() === '-') {
            const op = parts[pos++];
            const next = product(depth);
            value = finite(op === '+' ? value + next : value - next);
        }
        return value;
    }
    const left = sum(0);
    let result: number | boolean = left;
    if (constraint) {
        const comparison = parts[pos++];
        if (!['<', '<=', '>', '>='].includes(comparison)) throw invalid();
        const right = sum(0);
        result =
            comparison === '<'
                ? left < right
                : comparison === '<='
                  ? left <= right
                  : comparison === '>'
                    ? left > right
                    : left >= right;
    }
    if (pos !== parts.length) throw invalid();
    return result;
}
