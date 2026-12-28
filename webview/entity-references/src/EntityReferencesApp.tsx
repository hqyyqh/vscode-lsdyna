import { useEffect, useRef, useState } from 'react';
import type {
    EntityReferenceLocationItem,
    EntityReferencesViewState,
} from '../../../src/client/entityReferencesProtocol';
import type { EntityReferencesTransport } from './transport';
import { ReferenceIcon } from './ReferenceIcon';
import { mergeEntityReferencePage } from './mergeEntityReferencePage';

function FileLocation({ item }: { item: EntityReferenceLocationItem }) {
    if (!item.fileLabel || item.line === undefined) return <span className="result-file">{item.description}</span>;
    const split = item.fileLabel.lastIndexOf('/');
    return <>
        <span className="result-file">{item.fileLabel.slice(split + 1)}</span>
        <span className="result-line">:{item.line}</span>
        {split >= 0 && <span className="result-directory">· {item.fileLabel.slice(0, split) || '/'}</span>}
    </>;
}

export function EntityReferencesApp({ transport }: { transport: EntityReferencesTransport }) {
    const [state, setState] = useState<EntityReferencesViewState | null>(null);
    const [actionError, setActionError] = useState<{ revision: number; message: string } | null>(null);
    const [refreshPending, setRefreshPending] = useState(false);
    const [pendingLabel, setPendingLabel] = useState('');
    const [initialError, setInitialError] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const mounted = useRef(false);
    const refreshLock = useRef(false);
    const openLock = useRef(false);
    const mainRef = useRef<HTMLElement>(null);

    useEffect(() => {
        let live = true;
        mounted.current = true;
        setInitialError(false);
        const accept = (next: EntityReferencesViewState) => {
            if (!live) return;
            setInitialError(false);
            setState(previous => mergeEntityReferencePage(previous, next));
        };
        const timer = setTimeout(() => { if (live) setInitialError(true); }, 10000);
        Promise.resolve().then(() => transport.ready()).then(next => { clearTimeout(timer); accept(next); }, () => { clearTimeout(timer); if (live) setInitialError(true); });
        const stopState = transport.onStateChanged(next => { clearTimeout(timer); accept(next); });
        const stopFocus = transport.onFocus(() => requestAnimationFrame(() => mainRef.current?.focus()));
        return () => { live = false; mounted.current = false; clearTimeout(timer); stopState(); stopFocus(); };
    }, [transport, attempt]);

    useEffect(() => {
        if (!state?.locale) return;
        const previous = document.documentElement.lang;
        document.documentElement.lang = state.locale === 'zh' ? 'zh-CN' : 'en';
        return () => { document.documentElement.lang = previous; };
    }, [state?.locale]);

    const error = actionError?.revision === state?.revision ? actionError?.message : '';
    const zh = state?.locale === 'zh' || (!state && document.documentElement.lang.startsWith('zh'));
    const failed = zh ? '操作未完成，请重试。' : 'The operation did not complete. Please try again.';
    if (!state) return <div className="loading" role={initialError ? 'alert' : 'status'}>
        {initialError ? failed : zh ? '正在加载…' : 'Loading…'}
        {initialError && <button type="button" className="primary" onClick={() => setAttempt(value => value + 1)}>{zh ? '重试' : 'Retry'}</button>}
    </div>;

    const busy = refreshPending || state.status === 'loading';
    const run = async (action: () => Promise<boolean>, label = zh ? '正在处理…' : 'Working…', showProgress = true, lock = refreshLock) => {
        if (lock.current || state.status === 'loading') return;
        lock.current = true;
        if (showProgress) { setRefreshPending(true); setPendingLabel(label); }
        setActionError(null);
        try { if (!await action() && mounted.current) setActionError({ revision: state.revision, message: failed }); }
        catch { if (mounted.current) setActionError({ revision: state.revision, message: failed }); }
        finally { lock.current = false; if (showProgress && mounted.current) setRefreshPending(false); }
    };

    const resolvedScope = state.scope.selected;
    const navigable = state.status === 'ready' || state.status === 'partial';
    const open = (id: string, side: boolean) => run(() => transport.open(state.revision, id, side), '', false, openLock);
    const statusMessage = state.scanning ? (state.labels.finding || state.labels.loading)
        .replace('{0}', String((state.activeSession?.definitionCount || 0) + (state.activeSession?.referenceCount || 0)))
        : state.status === 'loading' ? state.labels.loading : refreshPending ? pendingLabel :
        ['partial', 'stale', 'needs-refresh', 'incomplete', 'missing'].includes(state.status) ? state.labels[state.status] :
        !state.activeSession && state.status === 'empty' ? state.labels.empty : '';
    const target = state.activeSession;
    const showEmptyActions = !state.message && !state.activeSession && state.status === 'empty' && !busy;
    const targetDefinition = !state.scanning && !state.ambiguous && target?.entityKindLabel && target.definitionCount === 1 && state.definitions.length === 1
        ? state.definitions[0] : undefined;
    const cueSplit = state.guideCue?.target === 'split' && Boolean(targetDefinition);

    return <main ref={mainRef} tabIndex={-1} lang={state.locale} aria-label={state.labels.title}>
        {(state.message || error || target) && <section className="query-editor">

            {state.message && <div className="status-row" role="status">{state.message}</div>}
            {error && !state.message && <div className="input-error" role="alert">{error}</div>}
            {target && <div className="target-compact" aria-label={target.label}>
                <div className="target-compact-row">
                    {target.entityKindLabel && <span className="entity-type">{target.entityKindLabel}</span>}
                    <strong className="entity-id">{target.entityId || target.label}</strong>
                    {target.pinned && <span className="result-badge">{state.labels.fixed}</span>}
                </div>
                {targetDefinition && <div className="target-actions">
                    <button type="button" className="icon-button" disabled={!navigable} aria-label={state.labels.openDefinition} title={`${state.labels.openDefinition}\n${targetDefinition.detail}`} onClick={() => void open(targetDefinition.locationId, false)}>
                        <ReferenceIcon name="definition" />
                    </button>
                    <button type="button" className={`icon-button${cueSplit ? ' guide-spotlight' : ''}`} disabled={!navigable} aria-label={state.labels.openSide} title={`${state.labels.openSide}\n${targetDefinition.detail}`} onClick={() => void open(targetDefinition.locationId, true)}>
                        <ReferenceIcon name="side" />
                    </button>
                </div>}
                {targetDefinition ? <button className="target-keyword definition-link" disabled={!navigable}
                    title={targetDefinition.detail} onClick={() => void open(targetDefinition.locationId, false)}>
                    {target.keyword && `${target.keyword} · `}<FileLocation item={targetDefinition} /></button>
                    : target.keyword && <span className="target-keyword">{target.keyword}</span>}
            </div>}
            {cueSplit && state.guideCue && <div className="guide-cue" role="status">
                <span className="guide-cue-arrow" aria-hidden="true" />
                <span>{state.guideCue.text}</span>
            </div>}
            {target?.entityName && <div className="target-name" title={target.entityName}>{target.entityName}</div>}
            {target?.scopePath && resolvedScope === 'project' && <div className="source-file" title={target.scopePath}>
                    {target.scopePath.split(/[\\/]/).pop()}
            </div>}
        </section>}

        {state.following && <div className="status-row follow-row" role="status" aria-label={state.labels.follow}>
            {target?.pinned
                ? state.labels.followPaused
                : <button type="button" className="follow-toggle" disabled={busy}
                    onClick={() => void run(() => transport.toggleFollow(state.revision), '', false)}>
                    {state.labels.followOn}
                </button>}
        </div>}
            {state.pinnedSessions.length > 0 && <details className="pinned">
                <summary>{state.labels.pinned} ({state.pinnedSessions.length})</summary>
                {state.pinnedSessions.map(session => <div className="pinned-row" key={session.key}>
                    <button type="button" className={`pinned-select${session.active ? ' active' : ''}`}
                        aria-current={session.active ? 'true' : undefined}
                        disabled={busy} onClick={() => void run(() => transport.selectSession(state.revision, session.key))} title={session.scopePath} aria-description={session.scopePath}>{session.label}
                        {session.scopePath && <small data-path={session.scopePath}>{session.scopeLabel} · {session.scopePath.split(/[\\/]/).pop()}
                            {session.scopeDirectory && ' · ' + session.scopeDirectory}</small>}
                    </button>
                    <button type="button" className="icon-button" title={state.labels.remove}
                        aria-label={state.labels.remove}
                        disabled={busy} onClick={() => void run(() => transport.removeSession(state.revision, session.key))}><ReferenceIcon name="close" /></button>
                </div>)}
                <button type="button" className="clear"
                    disabled={busy} onClick={() => void run(() => transport.clear(state.revision))}>{state.labels.clear}</button>
            </details>}

        <div className="result-content">
            {!error && statusMessage && statusMessage !== state.message && (!state.message || state.status !== 'empty') && <div className="status-row" role="status">
                <span>{statusMessage}</span>
            </div>}
            {showEmptyActions && <div className="empty-actions">
                <button type="button" className="primary" onClick={() => void run(() => transport.search(state.revision), '', false)}>{state.labels.search}</button>
                {!state.following && <button type="button" className="secondary-btn" onClick={() => void run(() => transport.toggleFollow(state.revision), '', false)}>
                    {state.labels.turnOnFollow}
                </button>}
            </div>}
            {target && ['stale', 'needs-refresh', 'incomplete'].includes(state.status) &&
                <button type="button" className="secondary-btn" disabled={busy} onClick={() => void run(() => transport.refresh(state.revision))}>
                    {state.labels.runAgain}</button>}
            {!state.scanning && !!state.reasonDetails?.length && <details className="coverage-details">
                <summary>{state.labels.details}</summary>
                <ul>{state.reasonDetails.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
            </details>}
            {state.largeFileOffer && <section className="large-file-offer" role="status">
                <strong>{state.largeFileOffer.fileName}</strong>
                {state.largeFileOffer.reason && <p>{state.largeFileOffer.reason}</p>}
                <button type="button" className="primary"
                    title={state.largeFileOffer.reason} disabled={busy} onClick={() => void run(() => transport.openLargeFile(state.revision, state.largeFileOffer!.token))}>
                    {state.labels.openLargeFile}
                </button>
            </section>}

            {state.activeSession && state.status !== 'missing' && <>
                {!targetDefinition && <ResultGroup title={state.ambiguous ? `${state.labels.definitions} · ${state.labels.candidates}` : state.labels.definitions}
                    headingTitle={state.ambiguous ? state.labels.ambiguous : undefined} items={state.definitions}
                    navigable={navigable} busy={busy} partial={state.status === 'partial'} complete={state.status === 'ready'}
                    total={state.activeSession.definitionCount}
                    hasMore={state.hasMoreDefinitions} loadMore={() => run(() => transport.loadMore(state.revision, 'definition'))}
                    open={open} labels={state.labels} />}
                <ResultGroup title={state.labels.references} items={state.references}
                    grouped groupCounts={state.referenceGroupCounts}
                    navigable={navigable} busy={busy} partial={state.status === 'partial'} complete={state.status === 'ready'}
                    total={state.activeSession.referenceCount}
                    hasMore={state.hasMoreReferences} loadMore={() => run(() => transport.loadMore(state.revision, 'reference'))}
                    open={open} labels={state.labels} />
                {state.status === 'ready' && !state.scanning && state.references.length === 0 && !state.hasMoreReferences && state.labels.noReferences && (
                    <p className="no-references">{state.labels.noReferences}</p>
                )}
            </>}


        </div>
    </main>;
}

function ResultGroup({ title, headingTitle, items, total, hasMore, loadMore, open, labels, navigable, busy, partial, complete, grouped = false, groupCounts }: {
    title: string;
    headingTitle?: string;
    items: EntityReferenceLocationItem[];
    total: number;
    hasMore: boolean;
    loadMore: () => Promise<unknown>;
    open: (locationId: string, side: boolean) => Promise<unknown>;
    labels: Record<string, string>;
    navigable: boolean;
    busy: boolean;
    partial: boolean;
    complete: boolean;
    grouped?: boolean;
    groupCounts?: Record<string, number>;
}) {
    if (items.length === 0 && !hasMore) return null;
    const pageCount = (partial ? labels.partialPageCount : labels.pageCount)
        ?.replace('{0}', String(items.length)).replace('{1}', String(total));
    const groups = new Map<string, EntityReferenceLocationItem[]>();
    for (const item of items) {
        const key = grouped ? item.entityKind || '' : '';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(item);
    }
    return <section className={navigable ? 'results' : 'results unavailable'}>
        {(!grouped || items.length === 0) && <h3 className="entity-group-heading" title={headingTitle}>
            <span>{title}</span>{' '}
            {complete && <span className="count">{total}</span>}
        </h3>}


        {[...groups].map(([kind, entries]) => <div className="entity-group" key={kind}>
        {grouped && <h3 className="entity-group-heading">

            <span>{entries[0].entityKindLabel || labels.referenceLocationsTitle}</span>
            <span className="count" title={labels.referenceLocations?.replace('{0}', String(groupCounts?.[kind] ?? entries.length))}>
                {groupCounts?.[kind] ?? entries.length}{partial || (!groupCounts && hasMore) ? '+' : ''}
            </span>
        </h3>}

        {entries.map(item => <div className="result-row" key={item.locationId}>
            <button type="button" className="result-main" disabled={!navigable}
                title={`${labels.openLocation}\n${item.entityName || item.keyword || item.label}\n${item.detail}`}
                aria-label={`${labels.openLocation}: ${item.entityId ? `${item.entityKindLabel || ''} ${item.entityId}, ${item.entityName || ''}, ` : ''}${item.label}, ${item.description}`}
                onClick={() => void open(item.locationId, false)}>
                <span className="result-primary">
                    <ReferenceIcon name={item.entityKind === 'curve' ? 'curve' : item.entityId ? 'entity' : 'keyword'} />
                    {item.entityId && <span className="result-id">{item.entityId}</span>}
                    <span className={item.entityName ? 'result-name entity-name' : 'result-name result-keyword'} title={item.entityName || item.keyword || item.label}>
                        {item.entityName || item.keyword || item.label}
                    </span>
                    {item.fieldName && <span className="result-badge">{item.fieldName}</span>}
                </span>
                <span className="result-location" title={item.detail}>
                    <ReferenceIcon name="file" />
                    <FileLocation item={item} />
                </span>
            </button>
                <button type="button" className="icon-button side" title={`${labels.openSide}\n${item.detail}`}
                    disabled={!navigable} aria-label={labels.openSide}
                    onClick={() => void open(item.locationId, true)}>
                    <ReferenceIcon name="side" />
                </button>
        </div>)}
        </div>)}
        {hasMore && <div className="pagination">
            <span>{pageCount}</span>
            <button type="button" className="load-more" disabled={busy || !navigable}
                onClick={() => void loadMore()}>{labels.loadMore}</button>
        </div>}
    </section>;
}
