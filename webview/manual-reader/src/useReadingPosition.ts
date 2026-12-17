import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ManualReadingMode, ReaderPosition, ReaderViewModel } from '../../../src/manual/readerProtocol';
import type { ReaderTransport } from './ReaderApp';
import { applyFontScaleCssVar } from './readerFontScale';

type Layout = NonNullable<ReaderPosition['layout']>;
const selector = '.markdown-body a[id], .markdown-body [data-unit-id][id]';

function maximum() {
    return Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
}

function measure(mode: ManualReadingMode, scale: number): Layout {
    const body = document.querySelector('.markdown-body')?.getBoundingClientRect();
    const toolbar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--reader-toolbar-height')) || 48;
    return { mode, scale, width: body?.width ?? 0, height: body?.height ?? 0, line: toolbar + 12 };
}

function sameLayout(a: Layout, b: Layout) {
    return a.mode === b.mode && a.scale === b.scale && Math.abs(a.line - b.line) <= 1
        && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

function nearest(nodes: Iterable<Element>, line: number) {
    let best: { id: string; offset: number; distance: number } | undefined;
    for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.bottom < line - 12 || rect.top >= innerHeight || rect.right < 0 || rect.left >= innerWidth) continue;
        const distance = Math.max(0, rect.top - line, line - rect.bottom);
        if (!best || distance < best.distance || (distance === best.distance && rect.top <= line)) {
            best = { id: node.id, offset: rect.top - line, distance };
        }
    }
    return best;
}

function restore(position: ReaderPosition, layout: Layout, reflow: boolean) {
    const { layout: saved, anchorId, scrollY, scrollRatio } = position;
    const limit = maximum();
    const anchor = anchorId ? document.getElementById(anchorId) : null;
    let y = scrollY;
    if (saved && (scrollRatio === 1 || scrollY === 0)) {
        y = scrollY === 0 ? 0 : limit;
    } else if (reflow || !saved || !sameLayout(saved, layout)) {
        if (anchor && saved?.offset !== undefined) {
            const rect = anchor.getBoundingClientRect();
            // Keep a shorter translation visible even if the original began above the viewport.
            const offset = Math.min(Math.max(0, innerHeight - layout.line - 1),
                Math.max(Math.min(0, 1 - rect.height), saved.offset));
            y = window.scrollY + rect.top - layout.line - offset;
        } else if (anchor) {
            anchor.scrollIntoView({ behavior: 'instant' });
            return;
        } else if (scrollRatio > 0 && limit) {
            y = limit * scrollRatio;
        }
    }
    window.scrollTo({ top: Math.max(0, Math.min(limit, y)), behavior: 'instant' });
}

export function useReadingPosition(view: ReaderViewModel | null, transport: ReaderTransport, scale: number) {
    const [progress, setProgress] = useState(0);
    const [showBackToTop, setShowBackToTop] = useState(false);
    const visible = useRef(new Set<Element>());
    const revision = useRef(view?.revision);
    const mode = view?.readingMode ?? view?.language ?? 'en';
    const visit = view?.positioning?.id ?? view?.location.sectionId;
    const previous = useRef<typeof visit>(undefined);
    const current = useRef({ mode, scale });
    const capture = useCallback((): ReaderPosition => {
        const layout = measure(current.current.mode, current.current.scale);
        const scrollY = Math.max(0, window.scrollY);
        const limit = maximum();
        // Observer entries are only candidates. Capture all fields together, even on a fast jump.
        const hit = nearest(visible.current, layout.line) ?? nearest(document.querySelectorAll(selector), layout.line);
        if (hit) layout.offset = hit.offset;
        return { scrollY, scrollRatio: limit ? Math.min(1, scrollY / limit) : 0, anchorId: hit?.id ?? null, layout };
    }, []);

    useLayoutEffect(() => { revision.current = view?.revision; }, [view?.revision]);

    useLayoutEffect(() => {
        const resized = previous.current === visit && current.current.scale !== scale && view ? capture() : undefined;
        current.current = { mode, scale };
        let last: ReaderPosition | undefined;
        previous.current = visit;
        applyFontScaleCssVar(scale);
        if (!view) return;
        const saved = resized || view.restore;
        const layout = measure(mode, scale);
        restore(saved, layout, Boolean(resized) || view.positioning?.intent === 'reflow');
        const candidates = visible.current;
        const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
            for (const entry of entries) {
                if (entry.isIntersecting) candidates.add(entry.target);
                else candidates.delete(entry.target);
            }
        }) : undefined;
        if (observer) document.querySelectorAll(selector).forEach(node => observer.observe(node));

        let frame: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let userScrolled = false;
        let lastInput = -Infinity;
        const interrupt = () => { lastInput = performance.now(); };
        const report = () => {
            const position = capture();
            last = position;
            userScrolled = false;
            transport.notify('reader/scrollChanged', { revision: revision.current, ...position });
        };
        const update = () => {
            frame = undefined;
            const limit = maximum();
            setProgress(limit ? Math.max(0, Math.min(100, window.scrollY * 100 / limit)) : 0);
            setShowBackToTop(window.scrollY > 320);
        };
        const onScroll = () => {
            userScrolled = true;
            if (frame === undefined) frame = requestAnimationFrame(update);
            clearTimeout(timer);
            timer = setTimeout(report, 200);
        };
        update();
        // Defer the initial bookmark until the observer has populated its candidate set.
        const initial = requestAnimationFrame(() => { last = capture(); });
        const body = document.querySelector('.markdown-body');
        const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
            const bookmark = last;
            if (!bookmark?.layout || performance.now() - lastInput < 200 || (userScrolled && Math.abs(window.scrollY - bookmark.scrollY) > 1)) return;
            const next = measure(mode, scale);
            if (!next.width || !next.height || sameLayout(bookmark.layout, next)) return;
            restore(bookmark, next, true);
            last = capture();
            onScroll();
        }) : undefined;
        if (body) resize?.observe(body);
        const toolbar = document.querySelector('.reader-toolbar');
        if (toolbar) resize?.observe(toolbar);
        const inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
        for (const event of inputEvents) window.addEventListener(event, interrupt, { passive: true });
        window.addEventListener('scroll', onScroll, { passive: true });
        return () => {
            for (const event of inputEvents) window.removeEventListener(event, interrupt);
            window.removeEventListener('scroll', onScroll);
            observer?.disconnect();
            resize?.disconnect();
            candidates.clear();
            cancelAnimationFrame(initial);
            if (frame !== undefined) cancelAnimationFrame(frame);
            clearTimeout(timer);
        };
    }, [visit, mode, scale, transport, capture, view?.content.kind]);

    const backToTop = useCallback(() => {
        const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    }, []);
    return { progress, showBackToTop, backToTop, capture };
}
