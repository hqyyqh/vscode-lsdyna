import React, { useEffect, useId, useRef, useState } from 'react';
import type {
    ManualLanguage,
    ManualLocation,
    ManualSearchMode,
    ManualSearchResult,
} from '../../../src/manual/readerProtocol';
import type { ReaderMessages } from './readerI18n';

function escaped(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function HighlightedText({ text, query }: { text: string; query: string }): React.JSX.Element {
    const needle = query.trim();
    if (!needle) return <>{text}</>;
    const rawTokens = needle.split(/[\s_-]+/).map(t => t.replace(/^\*/, '')).filter(t => t.length >= 2);
    const terms = [...new Set([needle, ...rawTokens])].filter(Boolean).sort((a, b) => b.length - a.length);
    if (!terms.length) return <>{text}</>;
    const pattern = new RegExp(`(${terms.map(escaped).join('|')})`, 'ig');
    const pieces = text.split(pattern);
    return <>{pieces.map((piece, index) => index % 2 === 1
        ? <mark key={`${piece}-${index}`}>{piece}</mark>
        : <React.Fragment key={`${piece}-${index}`}>{piece}</React.Fragment>)}</>;
}

interface SearchPopoverProps {
    query: string;
    submittedQuery: string;
    submittedMode: ManualSearchMode;
    truncated?: boolean;
    mode: ManualSearchMode;
    language: ManualLanguage;
    results: ManualSearchResult[];
    pending: boolean;
    error: string | null;
    messages: ReaderMessages;
    searchButtonRef: React.RefObject<HTMLButtonElement | null>;
    onQueryChange: (value: string) => void;
    onModeChange: (mode: ManualSearchMode) => void;
    onSubmit: () => void;
    onNavigate: (target: ManualLocation) => void;
    onClose: () => void;
}

export function SearchPopover({
    query, submittedQuery, submittedMode, truncated, mode, language, results, pending, error, messages,
    searchButtonRef, onQueryChange, onModeChange, onSubmit, onNavigate, onClose,
}: SearchPopoverProps): React.JSX.Element {
    const rootRef = useRef<HTMLElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const listId = useId();
    const [activeIndex, setActiveIndex] = useState(0);
    const isKeyword = mode !== 'fulltext';
    useEffect(() => { inputRef.current?.focus(); inputRef.current?.select(); }, []);
    useEffect(() => setActiveIndex(index => Math.min(index, Math.max(0, results.length - 1))), [results.length]);
    useEffect(() => {
        if (results.length) document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
    }, [activeIndex, listId, results.length]);

    // Close when pressing outside the popover; ignore the toolbar search toggle (it owns open/close).
    useEffect(() => {
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (rootRef.current?.contains(target)) return;
            if (searchButtonRef.current?.contains(target)) return;
            onClose();
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => document.removeEventListener('pointerdown', onPointerDown, true);
    }, [onClose, searchButtonRef]);

    const currentResults = !pending && !error && submittedMode === mode && query.trim() === submittedQuery.trim();
    const choose = (index: number) => {
        if (!currentResults) return;
        const result = results[index];
        if (!result) return;
        onNavigate(result.location);
        onClose();
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
        const target = event.target;
        if (target instanceof HTMLButtonElement && target.getAttribute('role') === 'option') {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            const buttons = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('.reader-search-results button[role="option"]') ?? []);
            const current = buttons.indexOf(target);
            if (current < 0 || !buttons.length) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 0
                : event.key === 'End' ? buttons.length - 1
                : event.key === 'ArrowDown' ? (current + 1) % buttons.length
                : (current - 1 + buttons.length) % buttons.length;
            setActiveIndex(next);
            buttons[next].focus();
            return;
        }
        if (!(target instanceof HTMLInputElement)) return;
        if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex(index => results.length ? (index + 1) % results.length : 0); return; }
        if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex(index => results.length ? (index - 1 + results.length) % results.length : 0); return; }
        if (event.key === 'Enter') {
            event.preventDefault();
            if (results.length && currentResults) choose(activeIndex);
            else if (!pending) onSubmit();
        }
    };

    const hint = !submittedQuery
        ? (isKeyword ? messages.searchHintKeyword : messages.searchHintFulltext)
        : null;

    // Keep last count visible while a follow-up search is in flight (avoids "N results" ↔ "Searching…" flicker).
    const showSearching = pending && results.length === 0 && !submittedQuery;
    const summary = error
        || (showSearching
            ? messages.searching
            : (submittedQuery
                ? (truncated ? messages.truncated : results.length ? messages.resultCount(results.length) : messages.noResults)
                : (hint || messages.searchHint)));

    return <section
        ref={rootRef}
        className="reader-search-popover"
        role="dialog"
        aria-label={messages.searchManuals}
        aria-busy={pending || undefined}
        onKeyDown={onKeyDown}
    >
        <div className="reader-search-controls">
            <div className="reader-search-input-wrap">
                <input
                    ref={inputRef}
                    type="search"
                    aria-label={messages.searchManuals}
                    aria-controls={listId}
                    aria-expanded={results.length > 0}
                    aria-activedescendant={results.length ? `${listId}-${activeIndex}` : undefined}
                    placeholder={isKeyword ? messages.searchModeKeyword : messages.searchManuals}
                    value={query}
                    onChange={event => onQueryChange(event.currentTarget.value)}
                />
                <button
                    type="button"
                    className="reader-search-mode-toggle"
                    aria-pressed={!isKeyword}
                    aria-label={isKeyword ? messages.searchModeKeywordTitle : messages.searchModeFulltextTitle}
                    title={isKeyword ? messages.searchModeKeywordTitle : messages.searchModeFulltextTitle}
                    onClick={() => onModeChange(isKeyword ? 'fulltext' : 'keyword')}
                >
                    {messages.searchModeFulltext}
                </button>
                <div className="reader-search-summary" role={error ? 'alert' : 'status'}>
                    <span>{summary}</span>
                    {isKeyword && submittedQuery && !pending && !error && results.length === 0 ? (
                        <button
                            type="button"
                            className="reader-search-expand"
                            onClick={() => onModeChange('fulltext')}
                        >
                            {messages.searchExpandExcerpts}
                        </button>
                    ) : null}
                </div>
            </div>
        </div>
        <div className="reader-search-results" id={listId} role="listbox" aria-label={messages.searchResults}>
            {results.map((result, index) => {
                const title = language === 'zh' && result.titleZh ? result.titleZh : result.titleEn;
                const needle = query.trim().toLowerCase();
                const alternate = title === result.titleEn ? result.titleZh : result.titleEn;
                const matched = result.matchedKeyword || result.location.matchedKeyword;
                const explanation = title.toLowerCase().includes(needle) ? undefined :
                    alternate?.toLowerCase().includes(needle) ? alternate :
                        matched && !title.toLowerCase().includes(matched.toLowerCase()) ? matched : undefined;
                return <button
                    id={`${listId}-${index}`}
                    type="button"
                    role="option"
                    title={[...new Set([title, alternate, explanation && matched, result.volumeTitle])].filter(Boolean).join(' · ')}
                    aria-disabled={!currentResults}
                    aria-selected={currentResults && index === activeIndex}
                    key={`${result.location.manualId}:${result.location.sectionId}`}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => choose(index)}
                >
                    <strong><HighlightedText text={title} query={query} /></strong>
                    {explanation && <small><HighlightedText text={explanation} query={query} /></small>}
                    {(result.volumeLabel || result.volumeTitle || result.chapterTitle) ? (
                        <small className="reader-search-location">
                            {[result.volumeLabel || result.volumeTitle, result.chapterTitle].filter(Boolean).join(' · ')}
                        </small>
                    ) : null}
                    {!isKeyword && result.preview ? <small><HighlightedText text={result.preview} query={query} /></small> : null}
                </button>;
            })}
        </div>
    </section>;
}
