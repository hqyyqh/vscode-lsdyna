// ASCII armor is a boundary between cards, not a keyword or a parameter row.
export const pgpBegin = '-----BEGIN PGP MESSAGE-----';
export const pgpEnd = '-----END PGP MESSAGE-----';

export function pgpMarker(line: string | Buffer) {
    if (line.length < pgpEnd.length) return;
    let i = 0;
    const at = (n: number) => typeof line === 'string' ? line.charCodeAt(n) : line[n];
    if (at(0) === 0xfeff) i++;
    else if (at(0) === 239 && at(1) === 187 && at(2) === 191) i = 3;
    while (at(i) === 32 || at(i) === 9) i++;
    if (at(i) !== 45 || at(i + 1) !== 45) return;
    const text = line.toString().trim();
    if (text === pgpBegin || text === pgpEnd) return text;
}

export function createPgpScan(onBoundary?: (opening: boolean) => void) {
    let inside = false;
    return (line: string | Buffer) => {
        const marker = pgpMarker(line);
        if (!marker) return inside;
        if (marker === pgpEnd && !inside) return false;
        if (marker === pgpBegin && inside) return true;
        inside = marker === pgpBegin;
        onBoundary?.(inside);
        return true;
    };
}
