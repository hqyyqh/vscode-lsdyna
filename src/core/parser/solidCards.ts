// ELEMENT_SOLID card sets repeat from EID/PID. The legacy header also
// carries N1..N8, so only the split form consumes a separate node card.
export function nextSolidCard(card: number, ortho: boolean, separateNodes: boolean): number {
    if (card === 1 && separateNodes) return 2;
    if (ortho && card <= 2) return 3;
    return card === 3 ? 4 : 1;
}

export function advanceSolidRow(card: number, ortho: boolean, row: string): number {
    const separate = card === 1 && (row.includes(',') ? row.split(',', 3).length <= 2 : !row.slice(16).trim());
    return nextSolidCard(card, ortho, separate);
}

export function solidCardOrdinal(rows: string[], ordinal: number, ortho: boolean): number | undefined {
    if (rows.length < ordinal - 1) return undefined;
    let card = 1;
    for (let i = 0; i < ordinal - 1; i++) {
        card = advanceSolidRow(card, ortho, rows[i]);
    }
    return card;
}
