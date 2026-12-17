import type { ManualIndexRepository, ManualLanguage, ManualLocation } from './ManualIndexRepository';
import type { ReaderPosition } from './readerProtocol';

export type HistoryEntry = ManualLocation & { position?: ReaderPosition; departingRevision?: number };

export function positionOf(value?: ReaderPosition): ReaderPosition | undefined {
    if (!value || !Number.isFinite(value.scrollY)) return;
    const result: ReaderPosition = {
        scrollY: Math.max(0, value.scrollY),
        scrollRatio: Number.isFinite(value.scrollRatio) ? Math.min(1, Math.max(0, value.scrollRatio)) : 0,
        anchorId: typeof value.anchorId === 'string' && value.anchorId.length < 1024 ? value.anchorId || null : null,
    };
    const layout = value.layout;
    if (layout && ['zh', 'en', 'bilingual'].includes(layout.mode)
        && [layout.width, layout.height, layout.scale, layout.line].every(n => Number.isFinite(n) && n >= 0)
        && (layout.offset === undefined || Number.isFinite(layout.offset))) {
        const { mode, width, height, scale, line, offset } = layout;
        result.layout = { mode, width, height, scale, line, offset };
    }
    return result;
}

export function locationKey(location: ManualLocation): string {
    return JSON.stringify([location.manualId, location.sectionId, location.anchorId || '']);
}

export function finishDeparture(history: HistoryEntry[], current: number, revision: number, position: ReaderPosition): void {
    // Only an external navigation may finish the exact visit it displaced, once.
    if (!Number.isSafeInteger(revision)) return;
    const entry = history.find(item => item.departingRevision === revision);
    if (entry && entry !== history[current]) {
        entry.position = position;
        delete entry.departingRevision;
    }
}

export function refreshHistory(entries: HistoryEntry[], current: number, repository: ManualIndexRepository, language: ManualLanguage): number {
    let historyIndex = -1;
    const history = entries.map((entry, index) => {
        const section = repository.getSection(entry.manualId, entry.sectionId);
        if (!section) return null;
        if (index <= current) historyIndex++;
        return {
            ...entry,
            departingRevision: undefined,
            position: entry.position && { ...entry.position, layout: undefined, anchorId: null },
            title: language === 'zh' && section.titleZh ? section.titleZh : section.titleEn,
            pdfPage: section.pdfPage ?? null,
            anchorId: entry.anchorId && section.anchors.includes(entry.anchorId) ? entry.anchorId : section.anchors[0] || null,
        };
    }).filter(Boolean);
    entries.splice(0, entries.length, ...history);
    return historyIndex;
}
