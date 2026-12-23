'use strict';

/**
 * Pure helpers for the manual Activity Bar TOC and search presentation.
 * Chapters are aggregated from pack paths:
 *   documents/.../chunks/<chapterKey>/...
 * so the sidebar can render volume → chapter → section instead of a flat list.
 */

export interface SidebarSectionLike {
    sectionId: string;
    titleEn: string;
    titleZh?: string;
    pathEn: string;
    level?: number;
}

export interface ChapterGroup<T extends SidebarSectionLike = SidebarSectionLike> {
    key: string;
    label: string;
    labelZh?: string;
    /** Present when a multi-section chapter's first section is its own overview page. */
    overviewSectionId?: string;
    sections: T[];
}

/** Fallback bucket when pathEn has no /chunks/<dir>/ segment. */
export const ROOT_CHAPTER_KEY = '_root';

/** Shorten verbose manifest volume titles consistently across TOC and search. */
export function formatShortVolumeTitle(title: string): string {
    return (title || '')
        .replace(/^LS-DYNA\s+(?:dev\s+)?/i, '')
        .replace(/^Keyword Manual (Vol [IVX]+)(?:\s*[–—-]\s*(.+))?$/,
            (_, volume, subtitle) => `${volume} · ${subtitle || 'Keyword Manual'}`);
}

/** Compact volume badge (e.g. Vol I, Vol II) for the configured manual pack. */
export function compactVolumeLabels(documents: readonly { manualId: string; title: string }[]): Map<string, string> {
    const labels = new Map<string, string>();
    for (const { manualId, title } of documents) {
        const token = title.match(/\bVol(?:ume)?\.?\s+([IVXLCDM]+|\d+)\b/i);
        if (token) labels.set(manualId, `Vol ${token[1].toUpperCase()}`);
    }
    return labels;
}

/** True when a heading is a single canonical LS-DYNA keyword token (e.g. *CONTACT). */
export function isPureKeywordHeading(title: string): boolean {
    return /^\*[A-Z][A-Z0-9_]*$/i.test((title || '').trim());
}

/**
 * Extracts a copyable LS-DYNA keyword from a section title.
 * Supports single keywords (*CONTACT) and compound/annotated titles
 * (*MAT_ELASTIC (*MAT_001), *SECTION_SHELL_{OPTION}, *MAT_001 / *MAT_ELASTIC).
 */
export function extractCopyableKeyword(title: string): string | null {
    const value = (title || '').trim();
    if (!value.startsWith('*')) return null;
    const match = value.match(/^(\*[A-Z][A-Z0-9_]*)(?=$|[\s(/,{–—-])/i);
    if (!match) return null;
    const cleaned = match[1].replace(/_+$/, '');
    return /^\*[A-Z][A-Z0-9_]*$/i.test(cleaned) ? cleaned : null;
}

/**
 * Format a section or chapter display title for the active UI locale.
 * Avoids duplicating identical Chinese/English titles (e.g. untranslated or compound keywords).
 */
export function formatSectionDisplayTitle(
    titleEn: string,
    titleZh: string | undefined,
    locale: 'en' | 'zh',
): string {
    const en = (titleEn || '').trim();
    const zh = (titleZh || '').trim();
    if (locale === 'zh' && zh && zh.toLocaleLowerCase() !== en.toLocaleLowerCase() && !isPureKeywordHeading(en)) {
        return `${zh.replace(/[:：]\s*$/, '')} / ${en}`;
    }
    return en || zh;
}

/**
 * Extract a centered snippet window around the first matched query term in an excerpt.
 * Keeps output plain text (never injects HTML).
 */
export function buildCenteredExcerpt(preview: string, query: string, maxLength = 160, titles: string[] = []): string {
    const marker = /<!--\s*manual-table:[^>]*(?:-->|$)/i.exec(preview);
    const prose = marker ? preview.slice(0, marker.index) : preview;
    const needle = query.trim().toLocaleLowerCase();
    const terms = needle.split(/\s+/).filter(Boolean);
    const matches = (value: string) => terms.some(term => value.toLocaleLowerCase().includes(term));
    let text = (marker && matches(prose) ? prose : preview || '')
        .replace(/<!--\s*manual-table:[^>]*(?:-->|$)/gi, ' ')
        .replace(/(^|\s)\*\*(\*?[^*\n]+)\*\*(?=\s|$|[.,:])/g, '$1$2')
        .replace(/\|\s*:?-{3,}:?\s*(?=\|)/g, ' ')
        .replace(/\s+\|\s+/g, marker ? ' · ' : ' | ')
        .replace(/\s+/g, ' ').trim();
    for (const title of titles) {
        if (title && text.startsWith(title) && /^\s/.test(text.slice(title.length))) text = text.slice(title.length).trim();
    }
    if (!text || (titles.length && !matches(text))) return '';
    if (text.length <= maxLength) return text;
    const lower = text.toLocaleLowerCase();
    let hit = needle ? lower.indexOf(needle) : -1;
    if (hit < 0) {
        for (const term of terms) {
            const idx = lower.indexOf(term);
            if (idx >= 0 && (hit < 0 || idx < hit)) hit = idx;
        }
    }
    if (hit < 0 || hit + needle.length < maxLength) {
        return `${text.slice(0, maxLength - 1).trimEnd()}…`;
    }
    const start = Math.max(0, hit - Math.max(0, Math.min(maxLength - needle.length - 2, Math.floor(maxLength * 0.35))));
    const end = Math.min(text.length, start + maxLength - 2);
    const prefix = start > 0 ? '…' : '';
    const suffix = end < text.length ? '…' : '';
    return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

/**
 * Extract chapter directory from a pack-relative pathEn.
 * Examples:
 *   documents/en/vol-i/chunks/12_contact/12_08_....md → 12_contact
 *   documents/en/vol-i/chunks/node.md → _root (file directly under chunks)
 */
export function chapterKeyFromPath(pathEn: string): string {
    const normalized = (pathEn || '').replace(/\\/g, '/');
    const match = normalized.match(/\/chunks\/([^/]+)\//);
    if (match) return match[1];
    return ROOT_CHAPTER_KEY;
}

/** Humanize folder keys like 12_contact → 12 Contact. */
export function prettifyChapterKey(key: string): string {
    if (!key || key === ROOT_CHAPTER_KEY) return 'Sections';
    return key
        .replace(/[-_]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\b[a-z]/g, ch => ch.toUpperCase());
}

function keySlug(key: string): string {
    return (key || '').replace(/^\d+[-_\s]*/, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function isChapterOverviewSection(key: string, section: SidebarSectionLike | undefined): boolean {
    if (!section) return false;
    const slug = keySlug(key);
    const titleSlug = (section.titleEn || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (!slug || !titleSlug) return true;
    return titleSlug === slug;
}

/**
 * Prefer the first section's English title when it represents the chapter
 * (e.g. *CONTACT or a _00_ overview); otherwise fall back to prettifying the folder key.
 */
export function chapterLabel(key: string, sections: SidebarSectionLike[]): string {
    const first = sections[0];
    const title = (first?.titleEn || '').trim();
    if (title && isChapterOverviewSection(key, first)) return title;
    return prettifyChapterKey(key);
}

/**
 * Group sections into chapters, preserving first-seen chapter order and
 * repository order within each chapter.
 */
export function buildChapterGroups<T extends SidebarSectionLike>(sections: T[]): ChapterGroup<T>[] {
    const order: string[] = [];
    const map = new Map<string, T[]>();
    for (const section of sections) {
        const key = chapterKeyFromPath(section.pathEn);
        if (!map.has(key)) {
            map.set(key, []);
            order.push(key);
        }
        map.get(key)!.push(section);
    }
    return order.map(key => {
        const groupSections = map.get(key)!;
        const first = groupSections[0];
        const label = chapterLabel(key, groupSections);
        const firstMatchesLabel = Boolean(first && first.titleEn.trim() === label);
        return {
            key,
            label,
            labelZh: firstMatchesLabel ? first?.titleZh : undefined,
            overviewSectionId: groupSections.length > 1 && firstMatchesLabel ? first.sectionId : undefined,
            sections: groupSections,
        };
    });
}

/** Relative indent level (0..2) for rendering subsection hierarchy inside a chapter. */
export function sectionIndentLevel(section: SidebarSectionLike, baseLevel: number): number {
    const raw = typeof section.level === 'number' && Number.isFinite(section.level) ? section.level : baseLevel;
    return Math.max(0, Math.min(2, raw - baseLevel));
}

/** Locate which chapter contains a section id (for expand-path). */
export function findChapterKeyForSection<T extends SidebarSectionLike>(
    groups: ChapterGroup<T>[],
    sectionId: string,
): string | null {
    for (const group of groups) {
        if (group.sections.some(section => section.sectionId === sectionId)) {
            return group.key;
        }
    }
    return null;
}
