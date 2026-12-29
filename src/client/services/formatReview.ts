import type { FormatFilter, FormatIssue } from '../../core/diagnostics/lightweightFormatScanner';

export type Finding = { issue: FormatIssue; keyword: string; block: number; mode: string };
export type Scope = 'one' | 'block' | 'file';
export type Hidden = { target: Finding; scope: Scope; count: number };
type Review = { version: number; groups: Hidden[]; filter: FormatFilter };

// One immutable document revision is the snapshot. No model text or paths are persisted.
const reviews = new Map<import('vscode').TextDocument, Review>();
export function reviewFor(document) {
    const entry = reviews.get(document);
    return entry?.version === document.version ? entry : undefined;
}

export function sameKind(target: Finding, issue: FormatIssue, keyword: string, mode: string) {
    const ref = target.issue;
    return target.keyword === keyword && target.mode === mode && ref.code === issue.code &&
        ref.field === issue.field && !!ref.keyword === !!issue.keyword && ref.colStart === issue.colStart && ref.colEnd === issue.colEnd;
}

function covers(group: Hidden, issue: FormatIssue, keyword: string, block: number, mode: string) {
    const { target, scope } = group;
    if (!sameKind(target, issue, keyword, mode)) return false;
    if (scope === 'file') return true;
    if (scope === 'block') return block === target.block;
    return target.issue.line === issue.line && target.issue.startChar === issue.startChar &&
        target.issue.endChar === issue.endChar;
}

export function setReview(document, groups: Hidden[]) {
    if (!groups.length) return reviews.delete(document);
    const filter: FormatFilter = (issue, keyword, block, mode) =>
        !groups.some(group => covers(group, issue, keyword, block, mode));
    reviews.set(document, { version: document.version, groups, filter });
    return true;
}

export function hideGroup(document, group: Hidden) {
    // A wider selection replaces its subsets. Counts include already hidden rows.
    const keep = (reviewFor(document)?.groups || []).filter(({ target }) =>
        !covers(group, target.issue, target.keyword, target.block, target.mode));
    setReview(document, [...keep, group]);
}

export function activeReviews() {
    return Array.from(reviews.entries()).filter(([doc, entry]) => reviewFor(doc) === entry);
}
