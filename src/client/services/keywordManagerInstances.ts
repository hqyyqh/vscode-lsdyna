const vscode = require('vscode');
const { nativeConditionalBinding } = require('../../core/semantics/nativeConditionalLayout');
const path = require('path');
const keywordSchema = require('../../core/keywordSchema');
const i18n = require('../../core/i18n');
const LARGE_DOCUMENT_LINE_THRESHOLD = 100000;
const {
    keywordInputFormat, stripKeywordInputFormatMarker,
} = require('../../core/parser/inputFormat');
const {
    collectBlocksFromLineReader,
} = require('../../core/parser/blockScanner');
const { resolveKeywordCategory } = require('../../core/keywordCategory');
const {
    getCatalogInputFormCatalogV4,
} = require("../../core/semantics/catalogInputFormCatalogV4");
import type { KeywordManagerHost } from './keywordManager';
import type { createManagerRecords } from './keywordManagerRecords';
import type { createManagerRules } from './keywordManagerRules';

export function createManagerInstances(
    host: KeywordManagerHost,
    recordsService: ReturnType<typeof createManagerRecords>,
    rulesService: ReturnType<typeof createManagerRules>,
) {
    const {
        readyCardEditBlockIndex, documentUriIdentity, nativeParameterContextForDocument,
        documentGlobalInputFormat, findKeywordLineForLine,
    } = host;
    const {
        OPTION_SWITCH_MAX_PHYSICAL_LINES, OPTION_SWITCH_MAX_DATA_RECORDS, collectOptionSwitchBlock,
        keywordSpellingFromLine, nativeFileLayoutKind, keywordManagerNativeFileSelection,
        keywordManagerNativeInstanceCounts,
    } = recordsService;
    const {
        isKeywordManagerUnauditedCatalogAllowed, keywordManagerCatalogNativeFormRules,
        keywordManagerLayoutDiagnostics,
    } = rulesService;

    function keywordOptionsEditorForModel(model, preferred = vscode.window.activeTextEditor) {
        if (!model?.uri) return null;
        const matchesDocument = document => document && !document.isClosed &&
            (!model.sourceDocument || document === model.sourceDocument) && documentUriIdentity(document) === model.uri;
        const matches = editor => matchesDocument(editor?.document);
        if (matches(preferred)) return preferred;
        const visible = (vscode.window.visibleTextEditors || []).find(matches);
        if (visible) return visible;
        const document = (vscode.workspace.textDocuments || []).find(matchesDocument);
        return document ? {
            document,
            selection: { active: new vscode.Position(model.keywordLine || 0, 0) },
        } : null;
    }

    async function locateKeywordManagerSource(model, editor = keywordOptionsEditorForModel(model)) {
        if (!model || !editor) return false;
        try {
            const visible = (vscode.window.visibleTextEditors || []).find(candidate =>
                documentUriIdentity(candidate.document) === model.uri);
            const sourceEditor = typeof vscode.window.showTextDocument === 'function'
                ? await vscode.window.showTextDocument(editor.document, {
                    viewColumn: visible?.viewColumn ?? vscode.ViewColumn.One,
                    preserveFocus: false,
                    preview: false,
                })
                : visible || editor;
            const diagnostic = keywordManagerLayoutDiagnostics(model)[0];
            const line = diagnostic?.controls?.find(control => control.fieldId === model.selectedFieldId)?.line
                ?? diagnostic?.line ?? model.keywordLine;
            const position = new vscode.Position(Math.min(Math.max(0, line), editor.document.lineCount - 1), 0);
            sourceEditor.selection = new vscode.Selection(position, position);
            sourceEditor.revealRange?.(
                new vscode.Range(position, position),
                vscode.TextEditorRevealType.InCenterIfOutsideViewport,
            );
            return true;
        } catch (_error) {
            return false;
        }
    }

    async function openKeywordManagerManual(model) {
        if (!model?.targetKeyword) return false;
        try {
            await vscode.commands.executeCommand('extension.manual.pickPackChapter', model.targetKeyword, 'reader');
            return true;
        } catch (_error) {
            return false;
        }
    }

    function keywordManagerDisplayName(identity) {
        if (!identity) return '';
        if (identity.title) return String(identity.title);
        if (identity.identity) return `${identity.identity.field} ${identity.identity.value}`;
        if (identity.missingIdentity) return `${identity.missingIdentity.field} ${i18n.get(
            identity.missingIdentity.status === 'empty' ? 'keywordManagerIdentityEmpty' : 'keywordManagerIdentityUnresolved')}`;
        if (Array.isArray(identity.signature)) {
            return identity.signature.map(item => `${item.field} ${item.value}`).join(' ↔ ');
        }
        return '';
    }

    function keywordManagerReadonlyUri(uri) {
        return !!uri?.scheme && typeof vscode.workspace.fs?.isWritableFileSystem === 'function' &&
            vscode.workspace.fs.isWritableFileSystem(uri.scheme) === false;
    }

    function keywordManagerInstanceFileState(document) {
        const uri = documentUriIdentity(document);
        const filePath = String(document?.uri?.fsPath || '');
        return {
            uri,
            filePath,
            fileName: filePath ? path.basename(filePath) : '',
            dirty: document?.isDirty === true,
            readonly: keywordManagerReadonlyUri(document?.uri),
        };
    }

    function keywordManagerExpandNativeInstances(document, instance, selectedLine, onParameterDependency = () => {}) {
        // Project entries can describe an unopened Include.
        if (!Number.isInteger(document?.lineCount) || typeof document.lineAt !== 'function') return [instance];
        if (instance.endLine - instance.line > OPTION_SWITCH_MAX_PHYSICAL_LINES ||
            instance.dataLineCount > OPTION_SWITCH_MAX_DATA_RECORDS) return [instance];
        const forms = keywordManagerCatalogNativeFormRules(instance.keyword);
        if (forms.length !== 1) return [instance];
        // Conditional sequences are one keyword block, including optional tails.
        if (nativeConditionalBinding(instance.keyword)) return [instance];
        const fileKind = nativeFileLayoutKind(forms[0], instance.keyword);
        if (!fileKind && forms[0].nativeDescriptorExtent?.consumption !== 'static-descriptor-records') return [instance];
        const grammar = forms[0].occurrenceGrammar;
        if (!fileKind && grammar?.sourceSha256 !== forms[0].catalogSource?.datasetSha256) return [instance];
        const block = collectOptionSwitchBlock(document, instance.line);
        if (block.status !== 'ready') return [instance];
        if (fileKind && block.records.some(record => record.text.includes('&'))) onParameterDependency();
        const counts = fileKind ? keywordManagerNativeFileSelection(document, instance.line, forms[0], block.records)?.counts :
            keywordManagerNativeInstanceCounts(grammar, block.records.length);
        if (!counts) return [instance];
        let physical = instance.line + 1;
        const selectionStarts: number[] = [];
        const lines = block.records.map(record => {
            selectionStarts.push(physical);
            physical += (record.comments || []).length;
            return physical++;
        });
        let start = 0;
        return counts.map((count, ordinal) => {
            const first = start; start += count;
            const line = lines[first], endLine = lines[start - 1];
            return { ...instance, instanceId: `${instance.uri}:${instance.line}:record:${first}`,
                line, endLine, headerLine: instance.line, recordStartIndex: first, dataLineCount: count,
                selectionStartLine: ordinal === 0 ? instance.line : selectionStarts[first],
                selected: selectedLine >= (ordinal === 0 ? instance.line : selectionStarts[first]) && selectedLine <= endLine };
        });
    }

    const keywordManagerInstanceDirectories = new WeakMap<object, {
        version: number; lineCount: number; blockIndex: any; instances: any[]; parameterContext?: any; typeKey?: string;
    }>();

    function cachedKeywordManagerDirectory(document, blockIndex, keyword = null) {
        const usableIndex = blockIndex?.lineCount === document.lineCount ? blockIndex : null;
        const cached = keywordManagerInstanceDirectories.get(document);
        return cached && (!cached.typeKey || keyword && cached.typeKey === keywordManagerTypeKey(keyword)) &&
            cached.version === document.version && cached.lineCount === document.lineCount &&
            cached.blockIndex === usableIndex && (!cached.parameterContext ||
                cached.parameterContext === nativeParameterContextForDocument(document)) ? cached : null;
    }

    function keywordManagerTypeKey(keyword) {
        const normalized = stripKeywordInputFormatMarker(String(keyword || '').trim().replace(/^\*/, '').toUpperCase());
        return keywordSchema.lookupKeywordSchema(normalized)?.canonicalName || normalized;
    }

    function keywordManagerNativeIdentitySource(document, instance) {
        const forms = keywordManagerCatalogNativeFormRules(instance.keyword);
        if (!forms.length) return null;
        if (forms.length !== 1 || instance.endLine - instance.line > OPTION_SWITCH_MAX_PHYSICAL_LINES ||
            instance.dataLineCount > OPTION_SWITCH_MAX_DATA_RECORDS) return { unverified: true };
        const block = collectOptionSwitchBlock(document, instance.line);
        if (block.status !== 'ready') return { unverified: true };
        const rows = block.records.map(record => record.text);
        let physical = instance.line + 1;
        const recordLines = block.records.map(record => { physical += (record.comments || []).length; return physical++; });
        const reading = require('../../core/semantics/nativeFileReadContext').nativeFileReadContext(
            forms[0].nativeForm || forms[0], document.lineAt(instance.line).text, rows, documentGlobalInputFormat(document),
            recordLines, nativeParameterContextForDocument(document));
        const records = reading.select()?.current;
        return records?.length === rows.length ? { rows, reading, records } : { unverified: true };
    }

    function keywordManagerSourceIdentity(document, instance, nativeSource = null) {
        if (nativeSource?.unverified) return { typeKey: keywordManagerTypeKey(instance.keyword), displayName: '', summary: [] };
        const { createKeywordIdentityAccumulator, summarizeKeywordIdentity, compactText } = require('../../core/keywordDisplayIdentity');
        const input = keywordInputFormat(document.lineAt(instance.headerLine ?? instance.line).text,
            documentGlobalInputFormat(document));
        const reader = createKeywordIdentityAccumulator(instance.keyword, {
            managerSummary: true, longFormat: input === 'long', percentFormat: input === 'i10',
        });
        for (let line = instance.headerLine !== undefined ? instance.line : instance.line + 1;
            line <= Math.min(instance.endLine, (instance.headerLine ?? instance.line) + 256) && !reader.isCaptureComplete(); line++) reader.acceptLine(document.lineAt(line).text);
        let identity = reader.finish({ dataLineCount: instance.dataLineCount });
        if (nativeSource) {
            const { rows, reading, records } = nativeSource;
            const first = instance.recordStartIndex ?? 0;
            const count = instance.recordStartIndex !== undefined ? instance.dataLineCount : rows.length;
            const values = [];
            let bytes = 0;
            for (let index = first; index < Math.min(rows.length, first + count, first + 32); index++) {
                bytes += Buffer.byteLength(rows[index], 'utf8');
                if (bytes > 8192) break;
                const cardIndex = records[index].cardIndex;
                if (cardIndex === 0 && /_TITLE$/.test(instance.keyword) && !reading.cards.has(0)) {
                    values.push({ name: 'TITLE', value: compactText(rows[index]), cardIndex: 1, fieldIndex: 0 });
                }
                for (const [fieldIndex, field] of (reading.cards.get(cardIndex)?.fields || []).entries()) {
                    const value = compactText(reading.read(rows[index], cardIndex, fieldIndex));
                    if (value) values.push({ name: String(field.name || '').trim().toUpperCase(),
                        value, cardIndex: cardIndex + 1, fieldIndex });
                }
            }
            identity = summarizeKeywordIdentity(instance.keyword, [], {
                managerSummary: true, sourceValues: values, dataLineCount: instance.dataLineCount,
            });
        }
        return { typeKey: keywordManagerTypeKey(instance.keyword), title: identity.title,
            identity: identity.identity, summary: identity.summary || identity.signature?.slice(0, 2) || [],
            displayName: keywordManagerDisplayName(identity) };
    }

    function keywordManagerInstances(document, selectedLine, blockIndex = readyCardEditBlockIndex(document), selectedBlock = null) {
        if (!document) return [];
        const fileState = keywordManagerInstanceFileState(document);
        const usableIndex = blockIndex?.lineCount === document.lineCount ? blockIndex : null;
        if (!usableIndex && document.lineCount > LARGE_DOCUMENT_LINE_THRESHOLD) return [];
        const project = instances => {
            const selected = instances.find(instance => selectedLine >= (instance.selectionStartLine ?? instance.line) && selectedLine <= instance.endLine);
            if (!selected) return [];
            return instances.filter(instance => instance.typeKey === selected.typeKey).map(({ selectionStartLine, ...instance }) => ({
            ...instance, ...fileState,
            selected: selectedLine >= (selectionStartLine ?? instance.line) && selectedLine <= instance.endLine,
            editLevel: 'view-only', reason: 'select-instance-to-evaluate',
            message: i18n.get('keywordManagerReasonSelectInstance'),
        }));
        };
        const completeCache = cachedKeywordManagerDirectory(document, usableIndex);
        if (completeCache) return project(completeCache.instances);
        const sourceLine = selectedBlock?.startLine ?? usableIndex?.findBlockAtLine?.(selectedLine)?.startLine ?? findKeywordLineForLine(document, selectedLine);
        const keyword = Number.isInteger(sourceLine) ? keywordSpellingFromLine(document.lineAt(sourceLine).text) : null;
        const cached = cachedKeywordManagerDirectory(document, usableIndex, keyword);
        if (cached) return project(cached.instances);
        const iterator = buildKeywordManagerInstanceDirectory(document, usableIndex, selectedBlock ? [selectedBlock] : null);
        let next = iterator.next();
        while (!next.done) next = iterator.next();
        if (!selectedBlock) keywordManagerInstanceDirectories.set(document, next.value);
        return project(next.value.instances);
    }

    function* buildKeywordManagerInstanceDirectory(document, usableIndex, selectedBlocks = null, typeKey = null) {
        const blocks = selectedBlocks || (usableIndex
            ? usableIndex.getOccurrences()
            : collectBlocksFromLineReader(document.lineCount, line => document.lineAt(line).text));
        let parameterDependent = false;
        const instances = [];
        for (const block of blocks) {
            const keyword = `*${stripKeywordInputFormatMarker(String(block.keyword || '').replace(/^\*/, ''))}`.toUpperCase();
            if (typeKey && keywordManagerTypeKey(keyword) !== typeKey) continue;
            yield keyword;
            const category = resolveKeywordCategory(keyword).primaryCategory;
            const startLine = Number(block.startLine);
            const endLine = Number(block.endLine);
            const instance = {
                instanceId: `${documentUriIdentity(document)}:${startLine}`,
                uri: documentUriIdentity(document),
                keyword,
                line: startLine,
                endLine,
                dataLineCount: Number(block.dataLineCount) || 0,
                occurrenceCount: 1,
                category,
                displayName: keywordManagerDisplayName(block.displayIdentity),
            };
            const expanded = keywordManagerExpandNativeInstances(document, instance, -1,
                () => { parameterDependent = true; });
            const nativeSource = keywordManagerNativeIdentitySource(document, instance);
            for (const { selected, ...item } of expanded) instances.push({ ...item,
                ...(nativeSource?.unverified ? keywordManagerSourceIdentity(document, item, nativeSource) : item.endLine - startLine > OPTION_SWITCH_MAX_PHYSICAL_LINES ? {
                    typeKey: keywordManagerTypeKey(keyword), title: block.displayIdentity?.title,
                    identity: block.displayIdentity?.identity, summary: block.displayIdentity?.signature?.slice(0, 2) || [],
                } : keywordManagerSourceIdentity(document, item, nativeSource)) });
        }
        const counts = new Map();
        for (const instance of instances) counts.set(instance.typeKey, (counts.get(instance.typeKey) || 0) + 1);
        for (const instance of instances) instance.occurrenceCount = counts.get(instance.typeKey) || 1;
        return { version: document.version, lineCount: document.lineCount,
            blockIndex: usableIndex, instances, ...(typeKey ? { typeKey } : {}),
            parameterContext: parameterDependent ? nativeParameterContextForDocument(document) : undefined };
    }

    async function prepareKeywordManagerInstances(document, blockIndex, isCurrent = () => true, keyword = null) {
        await require('../../core/keywordSchema').prepareKeywordSchema();
        if (!document || document.isClosed || !isCurrent()) return false;
        const usableIndex = blockIndex?.lineCount === document.lineCount ? blockIndex : null;
        if (!usableIndex && document.lineCount > LARGE_DOCUMENT_LINE_THRESHOLD) return false;
        const version = document.version, parameterContext = nativeParameterContextForDocument(document);
        const current = () => !document.isClosed && document.version === version && isCurrent() &&
            nativeParameterContextForDocument(document) === parameterContext;
        const resolvedValues = await parameterContext.flush?.();
        if (!current() || nativeParameterContextForDocument(document) !== parameterContext) return false;
        const cached = cachedKeywordManagerDirectory(document, usableIndex, keyword);
        if (!resolvedValues && cached && cached.version === version && cached.lineCount === document.lineCount &&
            cached.blockIndex === usableIndex && (!cached.parameterContext || cached.parameterContext === parameterContext)) return true;
        const catalog = getCatalogInputFormCatalogV4({ allowUnaudited: isKeywordManagerUnauditedCatalogAllowed() });
        let started = performance.now(), next;
        // Resolving a controller can expose another conditional card. Reuse the same
        // bounded value cache and rebuild the projection until no new values are needed.
        for (let attempt = 0; attempt < 64; attempt++) {
            const iterator = buildKeywordManagerInstanceDirectory(document, usableIndex, null,
                keyword ? keywordManagerTypeKey(keyword) : null);
            do {
                if (!current()) return false;
                next = iterator.next();
                if (!next.done) {
                    try { await catalog.prepareKeyword(next.value); }
                    catch { /* The normal model path reports catalog failures without authorizing writes. */ }
                }
                if (performance.now() - started >= 16) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                    started = performance.now();
                }
            } while (!next.done);
            const changed = await parameterContext.flush?.();
            if (!current()) return false;
            if (!changed) break;
            if (attempt === 63) return false;
        }
        if (!current() || (next.value.parameterContext &&
            next.value.parameterContext !== parameterContext)) return false;
        keywordManagerInstanceDirectories.set(document, next.value);
        // Keep final model construction out of the last catalog decoding turn.
        await new Promise(resolve => setTimeout(resolve, 0));
        return current();
    }

    function completeKeywordManagerInstances(model, document, blockIndex) {
        if (!model || model.stale || document.isClosed ||
            model.uri !== documentUriIdentity(document) || model.session?.documentVersion !== document.version ||
            !cachedKeywordManagerDirectory(document, blockIndex, model.currentKeyword)) return false;
        const instances = keywordManagerInstances(document, model.managerSelectionLine, blockIndex);
        const selected = instances.find(instance => instance.instanceId === model.selectedInstanceId);
        if (!selected) return false;
        const previous = model.managerInstances.find(instance => instance.instanceId === model.selectedInstanceId);
        if (previous) Object.assign(selected, { editLevel: previous.editLevel, reason: previous.reason, message: previous.message });
        model.managerInstances = instances;
        model.directoryStatus = 'ready';
        return true;
    }

    return {
        keywordOptionsEditorForModel, locateKeywordManagerSource, openKeywordManagerManual,
        keywordManagerDisplayName, keywordManagerReadonlyUri, keywordManagerInstanceFileState,
        keywordManagerExpandNativeInstances, keywordManagerInstanceDirectories,
        cachedKeywordManagerDirectory, keywordManagerTypeKey, keywordManagerInstances,
        prepareKeywordManagerInstances, completeKeywordManagerInstances,
    };
}
