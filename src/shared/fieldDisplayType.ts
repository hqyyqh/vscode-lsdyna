/** Presentation only. Numeric input descriptor codes are intentionally not accepted. */
const labels: Readonly<Record<string, readonly [string, string]>> = {
    real: ['Real', '实数'],
    integer: ['Integer', '整数'],
    string: ['Text', '文本'],
    bool: ['Boolean', '布尔值'],
};

export function fieldTypeLabel(type: string | null | undefined, chinese: boolean): string {
    if (typeof type !== 'string' || !type) return '';
    const names = type.split('/').map(part => {
        const key = part === 'float' || part === 'double' ? 'real' : part;
        return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key][chinese ? 1 : 0] : '';
    });
    return names.every(Boolean) ? names.join(chinese ? '或' : ' or ') : '';
}



/** Fixed-width output. Inspect the token only when the declaration explicitly permits both types. */
export function leftAlignFieldValue(type: string | null | undefined, value: string, legacyText: boolean): boolean {
    if (!type) return legacyText;
    const types = type.toLowerCase().split('/');
    if (!types.some(t => ['string', 'char', 'character'].includes(t))) return false;
    if (types.length === 1) return true;
    const token = value.trim();
    if (types.includes('integer') && /^[+-]?\d+$/.test(token)) return false;
    if (types.some(t => ['real', 'float', 'double'].includes(t)) &&
        /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[de][+-]?\d+)?$/i.test(token)) return false;
    return true;
}
