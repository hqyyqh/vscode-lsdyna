'use strict';

import type { NotificationType, RequestType } from 'vscode-messenger-common';
import type { ManualLanguage, ManualReadingMode, ManualLocation, ManualSearchMode, ManualSearchResult, ManualSearchScope } from './manualTypes';
export type { ManualLanguage, ManualReadingMode, ManualLocation, ManualSearchMode, ManualSearchResult, ManualSearchScope } from './manualTypes';

export interface ReaderPosition {
    scrollY: number;
    scrollRatio: number;
    anchorId: string | null;
    layout?: {
        mode: ManualReadingMode;
        width: number;
        height: number;
        scale: number;
        line: number;
        offset?: number;
    };
}

export type ReaderUiLocale = 'en' | 'zh';

/** Host-owned toolbar identity (volume / chapter). Location stays navigation-only. */
export interface ReaderChromeIdentity {
    /** Manifest document title, e.g. "Volume I". Fallback: manualId. */
    volumeTitle: string;
    volumeLabel?: string;
    /** Chapter label from chunks/<dir> grouping. Empty when unknown. */
    chapterLabel: string;
    /** Raw chapter key (e.g. 12_contact); null when unresolved. */
    chapterKey?: string | null;
}

export interface ReaderViewModel {
    revision: number;
    location: ManualLocation;
    language: ManualLanguage;
    readingMode?: ManualReadingMode;
    canCompareLanguages?: boolean;
    uiLocale: ReaderUiLocale;
    /** False for English-only packs — host/UI hide language toggle. */
    canToggleLanguage: boolean;
    /** False when the current volume has no accessible PDF file in this pack. */
    hasPdf?: boolean;
    /** Sticky toolbar document identity (volume · chapter). */
    chrome: ReaderChromeIdentity;
    content:
        | {
            kind: 'document';
            markdown: string;
            comparison?: boolean;
            chunkBaseUri: string;
            sentencePairs: Array<{ primary: string; secondary: string; unitId?: string }>;
        }
        | { kind: 'error'; message: string };
    navigation: {
        canBack: boolean;
        canForward: boolean;
        canPreviousSection: boolean;
        canNextSection: boolean;
    };
    search: {
        query: string;
        scope: ManualSearchScope;
        mode: ManualSearchMode;
        truncated?: boolean;
        results: ManualSearchResult[];
    };
    restore: ReaderPosition;
    /** Changes only when the document should be positioned, never for search updates. */
    positioning?: { id: number; intent: 'navigate' | 'external' | 'history' | 'resume' | 'reflow' };
}

export interface ReaderRevisionRequest { revision: number }
interface ReaderDeparture extends ReaderRevisionRequest { position?: ReaderPosition }
export type ReaderNavigateTarget = 'back' | 'forward' | 'previousSection' | 'nextSection' | ManualLocation;
export interface ReaderNavigateRequest extends ReaderDeparture { target: ReaderNavigateTarget }
export interface ReaderSearchRequest extends ReaderRevisionRequest {
    query: string;
    scope: ManualSearchScope;
    mode?: ManualSearchMode;
}
export interface ReaderOpenLinkRequest extends ReaderDeparture { href: string }
export interface ReaderScrollChanged extends ReaderRevisionRequest, ReaderPosition { departed?: boolean }

export const ReaderReadyRequest: RequestType<ReaderRevisionRequest, ReaderViewModel> = { method: 'reader/ready' };
export const ReaderNavigateRequestType: RequestType<ReaderNavigateRequest, boolean> = { method: 'reader/navigate' };
export const ReaderToggleLanguageRequest: RequestType<ReaderDeparture & { mode?: ManualReadingMode; anchorId?: string }, boolean> = { method: 'reader/toggleLanguage' };
export const ReaderSearchRequestType: RequestType<ReaderSearchRequest, boolean> = { method: 'reader/search' };
export const ReaderOpenLinkRequestType: RequestType<ReaderOpenLinkRequest, boolean> = { method: 'reader/openLink' };
export const ReaderOpenPdfRequest: RequestType<ReaderRevisionRequest, boolean> = { method: 'reader/openPdf' };
export const ReaderScrollChangedNotification: NotificationType<ReaderScrollChanged> = { method: 'reader/scrollChanged' };
export const ReaderStateChangedNotification: NotificationType<ReaderViewModel> = { method: 'reader/stateChanged' };
