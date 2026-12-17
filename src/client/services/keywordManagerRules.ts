const { nativeConditionalBinding } = require('../../core/semantics/nativeConditionalLayout');
const keywordSchema = require('../../core/keywordSchema');
const i18n = require('../../core/i18n');
const { keywordInputFormat } = require('../../core/parser/inputFormat');
const {
    getCatalogInputFormCatalogV4,
} = require("../../core/semantics/catalogInputFormCatalogV4");
const { getLegalSelectorValues } = require("../../core/semantics/catalogPriorRules");
const keywordRecordSerializer = require('../../core/edit/keywordRecordSerializer');
const { parseNumericInput } = require('../../core/references/referenceInputValue');
const { NATIVE_FILE_SOURCE } = require("../../core/semantics/catalogNativeFileLayout");
const { nativeOptionalCardControl } = require('../../core/semantics/nativeOptionalCards');
import type { KeywordManagerHost } from './keywordManager';
import type { createManagerRecords } from './keywordManagerRecords';

export function createManagerRules(
    host: KeywordManagerHost,
    recordsService: ReturnType<typeof createManagerRecords>,
    catalogState: { failure: string; forms: WeakMap<object, Map<string, any>> | null },
) {
    const {
        nativeParameterContextForDocument, documentGlobalInputFormat, legacyOptionRecord,
    } = host;
    const {
        optionSwitchCardFromRecord, keywordSpellingFromLine, nativeSpellingBinding,
        isVerifiedNativeSpelling, nativeFileCatalogKeyword, nativeReaderLayoutKind, nativeFileLayoutCards,
        readNativeFileField, nativeBatchFixedBinding, contactThermalBinding, contactThermalSource,
        equivalentContactThermalSpelling, expandContactThermalRecords, nativeFileLayoutKind,
    } = recordsService;

    function isKeywordManagerUnauditedCatalogAllowed(): boolean {
        return process.env.DYNASENSE_ALLOW_UNAUDITED_CATALOG === '1';
    }

    function keywordManagerCatalogCatalogForm(keyword, fresh = false, displayKeyword = keyword) {
        const allowUnaudited = isKeywordManagerUnauditedCatalogAllowed();
        try {
            const catalog = getCatalogInputFormCatalogV4({ allowUnaudited });
            const forms = fresh ? undefined : catalogState.forms?.get(catalog);
            const key = displayKeyword === keyword ? keyword : JSON.stringify([keyword, displayKeyword]);
            if (forms?.has(key)) return forms.get(key);
            const form = displayKeyword === keyword ? catalog.resolveFormForKeyword(keyword) :
                catalog.formForKeyword(keyword, true, displayKeyword);
            if (form && !fresh && catalogState.forms) {
                const entries = forms || new Map();
                entries.set(key, form);
                catalogState.forms.set(catalog, entries);
            }
            return form;
        } catch (error) {
            catalogState.failure = (error instanceof Error ? error.message : String(error)) || 'Field catalog loading failed';
            return null;
        }
    }

    function keywordManagerCatalogAllowsWrite(keyword) {
        const source = keywordManagerCatalogCatalogForm(keyword, true)?.source;
        return source?.datasetSha256 === NATIVE_FILE_SOURCE &&
            source.conservationSatisfied === true && !source.isUnauditedDiagnostic;
    }

    function keywordManagerCatalogRules(keyword, referenceKey, exactFileForm = false, displayKeyword = keyword) {
        const form = exactFileForm ? getCatalogInputFormCatalogV4().formForKeyword(keyword, false, displayKeyword) :
            keywordManagerCatalogCatalogForm(keyword, false, displayKeyword);
        const ruleIds = Array.isArray(form?.reference?.[referenceKey]) ? form.reference[referenceKey] : [];
        return ruleIds.map(ruleId => ({
            ...form.rules[ruleId],
            catalogRuleId: ruleId,
            catalogSource: form.source,
            catalogKeyword: form.keyword,
        }));
    }

    function keywordManagerCatalogFormFingerprint(rule) {
        return JSON.stringify((rule?.cards || []).map(card => ({
            cardIndex: Number(card.cardIndex),
            fields: (card.fields || []).map(field => ({
                name: String(field.name || ''),
                type: String(field.type ?? ''),
                position: Number(field.position),
                width: Number(field.width),
                choices: (field.choices || []).map(String),
                defaultValue: field.defaultValue == null ? null : String(field.defaultValue),
            })),
        })));
    }

    function keywordManagerCatalogNativeFormRules(keyword) {
        const batch = nativeBatchFixedBinding(keyword);
        return keywordManagerCatalogRules(nativeFileCatalogKeyword(keyword), 'formRuleIds', isVerifiedNativeSpelling(keyword) && !contactThermalBinding(keyword)?.value, keyword).filter(rule => !batch || rule.cardSetId === batch.cardSetId).map(rule => {
            const optional = !nativeFileLayoutKind(rule, keyword) ? nativeOptionalCardControl(keyword, rule) : null;
            const cards = optional ? rule.cards.slice(0, optional.cardCount) : nativeFileLayoutCards(rule, keyword);
            return cards === rule.cards ? rule : { ...rule, cards, nativeForm: rule };
        });
    }

    function keywordManagerCatalogNativeFormRule(keyword, cardSetId = null) {
        const rules = keywordManagerCatalogNativeFormRules(keyword).filter(rule =>
            !cardSetId || rule.cardSetId === cardSetId);
        const fingerprints = new Map(rules.map(rule => [keywordManagerCatalogFormFingerprint(rule), rule]));
        return fingerprints.size === 1 ? [...fingerprints.values()][0] : null;
    }

    function keywordManagerCatalogEffectiveFormRules(keyword) {
        const stateRules = keywordManagerCatalogRules(keyword, 'fieldRuleIds');
        return keywordManagerCatalogNativeFormRules(keyword).flatMap(rawForm => {
            const sourceForm = rawForm.nativeForm || rawForm;
            const state = stateRules.find(rule => rule.cardSetId === rawForm.cardSetId);
            const binding = nativeConditionalBinding(keyword);
            if (state && !['unsupported-source', 'counted-occurrences'].includes(nativeReaderLayoutKind(sourceForm, keyword)) &&
                binding && !binding.steps.some(step => step?.tagged)) {
                return [{ ...state, spellingGroups: rawForm.spellingGroups, nativeForm: sourceForm },
                    { ...rawForm, nativeForm: sourceForm }];
            }
            if (nativeFileLayoutKind(rawForm, keyword)) return { ...rawForm, nativeForm: sourceForm };
            const nativeForm = rawForm.recordSelection
                ? { ...rawForm, cards: rawForm.recordSelection.cards } : rawForm;
            // The source-bound relation owns the complete active card composition.
            // A legacy state pool must not replace its prefix/selected-row layout.
            if (rawForm.recordSelection) return { ...nativeForm, nativeForm: sourceForm };
            const stateRule = stateRules.find(rule => rule.cardSetId === nativeForm.cardSetId);
            return stateRule ? {
                ...stateRule,
                spellingGroups: nativeForm.spellingGroups,
                nativeForm: sourceForm,
            } : { ...nativeForm, nativeForm: sourceForm };
        });
    }

    function keywordManagerCatalogEquivalentSpellings(rule, keyword) {
        const normalized = String(keyword || '').replace(/^\*/, '').toUpperCase();
        const group = (rule?.spellingGroups || []).find(candidate =>
            Array.isArray(candidate?.keywords) && candidate.keywords.includes(normalized));
        return group?.relation === 'native-equivalent-spellings'
            ? group.keywords.map(value => String(value).toUpperCase())
            : [normalized];
    }

    function preserveEquivalentNativeSpelling(form, keyword, requested, selectorSpelling) {
        if (contactThermalBinding(keyword) && equivalentContactThermalSpelling(requested, selectorSpelling)) return requested;
        const spellings = keywordManagerCatalogEquivalentSpellings(form, keyword).map(value => `*${value}`);
        return spellings.includes(requested) && spellings.includes(selectorSpelling) ? requested : selectorSpelling;
    }

    function keywordManagerCatalogSelectorRule(keyword) {
        const form = keywordManagerCatalogCatalogForm(nativeFileCatalogKeyword(keyword));
        const ruleIds = form?.reference?.selectorRuleIds || [];
        const rules = ruleIds.map(ruleId => form.rules[ruleId]).filter(Boolean);
        const selectors = rules.flatMap(rule => rule.selectors || []);
        return selectors.length ? {
            ruleId: 'lspp-native-input-form-selectors',
            selectors,
            catalogRuleId: ruleIds.join('+'),
            catalogRuleIds: ruleIds,
            catalogSource: form.source,
            catalogKeyword: form.keyword,
            canonicalKeyword: form.reference.aliasOf || form.keyword,
        } : null;
    }

    function keywordManagerCatalogSelectorSpelling(rule, selections) {
        const base = String(rule?.canonicalKeyword || rule?.catalogKeyword || '').toUpperCase();
        const suffixes = (rule?.selectors || []).flatMap(selector => {
            const selected = (selector.values || []).find(value =>
                String(value.value) === String(selections?.[selector.controlId] || ''));
            const suffix = String(selected?.keywordSuffix ||
                (selected ? selector.keywordSuffix : '') || '').toUpperCase();
            return suffix ? [{ order: Number(selector.parserCallOrder || 0), suffix }] : [];
        }).sort((left, right) => right.order - left.order);
        return `*${base}${suffixes.map(item => item.suffix).join('')}`;
    }

    // Source-bound geometry permits existing field compatibility checks. It does
    // not prove a fixed total record count or authorize dropping blank records.
    function keywordManagerStaticLayout(keyword, form) {
        const selector = keywordManagerCatalogSelectorRule(keyword);
        if (selector && !keywordManagerCatalogExplicitSpellingSelections(selector,
            `*${String(keyword).replace(/^\*/, '').toUpperCase()}`)) return false;
        return !!form && !form.states && !form.domains && !form.recordSelection && !form.controllerFields?.length &&
            !nativeFileLayoutKind(form, keyword) && !keywordManagerVerifiedTrailingRepeat(keyword, form) &&
            !keywordManagerCatalogRules(keyword, 'fieldRuleIds').length &&
            form.occurrenceGrammar?.kind === 'native-ordered-source-bound-records' &&
            (form.cards || []).every(card => !card.when && card.recordKind === 'fields' &&
                card.occurrence?.kind === 'source-bound');
    }

    function keywordManagerStaticSource(document, keywordLine, result) {
        if (result.block) result.block = { ...result.block, inputFormat:
            keywordInputFormat(document.lineAt(keywordLine).text, documentGlobalInputFormat(document)) };
        if (result.preservedTrailingRecords || result.block?.status !== 'ready') return;
        const keyword = keywordSpellingFromLine(document.lineAt(keywordLine).text);
        const forms = keywordManagerCatalogNativeFormRules(keyword);
        const selector = keywordManagerCatalogSelectorRule(keyword);
        const selected = keywordManagerCatalogExplicitSpellingSelections(selector, keyword);
        if (!forms.length || !forms.every(form => keywordManagerStaticLayout(keyword, form)) ||
            (selector && !selected)) return;
        const prefixCount = (selector?.selectors || []).reduce((count, control) => count +
            (control.values.find(value => value.value === selected[control.controlId])?.cards?.length || 0), 0);
        const counts = new Set(forms.map(form => form.cards.length + prefixCount));
        if (counts.size !== 1) return;
        const count = [...counts][0] as number;
        const records = result.block.records;
        if (records.length <= count || !records.slice(count).every(record => /^[ \t]*$/.test(record.text))) return;
        result.preservedTrailingRecords = records.slice(count);
        result.block = { ...result.block, records: records.slice(0, count) };
    }

    function keywordManagerUnverifiedRepeat(keyword, forms) {
        return forms.some(form => !nativeFileLayoutKind(form, keyword) &&
            form.occurrenceGrammar?.repeatResolution === 'source-compatible-native-card');
    }

    function keywordManagerValueIssue(field, rawValue, source = 'original', document = null, line = undefined) {
        const value = String(rawValue ?? '');
        const trimmed = value.trim();
        let code;
        if (/[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) code = 'characters';
        else if (value.length > Number(field.width)) code = 'width';
        else if (!trimmed) return undefined;
        else {
            const type = String(field.type ?? '').toLowerCase();
            const numericType = ![0, -2].includes(Number(field.type)) && type !== 'string';
            let candidate = trimmed;
            const input = numericType ? parseNumericInput(trimmed, { integerOnly: false }) : null;
            if (input?.kind === 'parameter' || input?.kind === 'expression') {
                return undefined;
            }
            if (!code && numericType) {
                const parsed = parseNumericInput(candidate.replace(/[dD]/g, 'e'), { integerOnly: false });
                const number = parsed.kind === 'numeric' ? parsed.value : NaN;
                if (!Number.isFinite(number)) code = 'number';
                else if ((Math.abs(Number(field.type)) === 1 || type === 'integer' || type === 'bool') &&
                    !Number.isInteger(number)) code = 'integer';
            }
            if (!code && field.choices?.length && !field.choices.some(choice => String(choice) === candidate ||
                (numericType && Number(String(choice).replace(/[dD]/g, 'e')) === Number(candidate.replace(/[dD]/g, 'e'))))) code = 'choice';
        }
        return code ? { code, source, severity: ['width', 'characters'].includes(code) ? 'error' : 'warning',
            blocksApply: source === 'draft' && ['width', 'characters'].includes(code),
            message: i18n.get(`keywordManagerValue_${code}`) } : undefined;
    }

    function keywordManagerLayoutDiagnostics(model) {
        if (!String(model.plan?.reason || '').startsWith('lspp-input-form-source-layout-')) return [];
        if (model.structureDiagnostic) return [model.structureDiagnostic];
        const keyword = model.currentKeyword;
        const forms = keywordManagerCatalogEffectiveFormRules(keyword);
        let code = model.inputFormResolution?.status === 'ambiguous' ? 'ambiguous' : 'evidence';
        if (code !== 'ambiguous' && keywordManagerUnverifiedRepeat(keyword, forms)) code = 'repeatUnsupported';
        else if (code !== 'ambiguous' && forms.some(form => form.states || form.recordSelection || nativeFileLayoutKind(form, keyword))) {
            code = 'control';
        }
        return [{ code, source: 'original', severity: 'warning', blocksApply: true, line: model.keywordLine,
            message: i18n.get(`keywordManagerLayout_${code}`) }];
    }

    function keywordManagerUnresolvedSource(document, keywordLine, result) {
        const keyword = keywordSpellingFromLine(document.lineAt(keywordLine).text);
        const records = result.block?.records || [];
        let line = keywordLine + 1;
        const lines = records.map(record => { line += (record.comments || []).length; return line++; });
        const binding = nativeConditionalBinding(keyword);
        const readings = keywordManagerCatalogNativeFormRules(keyword).map(rule => {
            const reading = require('../../core/semantics/nativeFileReadContext').nativeFileReadContext(rule.nativeForm || rule,
                document.lineAt(keywordLine).text, records.map(record => record.text), documentGlobalInputFormat(document),
                lines, records.some(record => record.text.includes('&')) ? nativeParameterContextForDocument(document) : undefined);
            return { reading, selected: reading.select(true) };
        });
        const unique = new Map(readings.map(item => [JSON.stringify({ kind: item.reading.kind,
            current: item.selected?.current, counts: item.selected?.counts, reasons: item.selected?.reasons,
            unboundedTail: item.selected?.unboundedTail, minimumRecords: item.selected?.minimumRecords,
            cards: [...item.reading.cards.values()].map(card => [card.cardIndex, card.fields]) }), item]));
        const resolved = unique.size === 1 ? [...unique.values()][0] : null;
        const expected = !resolved?.reading.readInputFailure && !resolved?.selected?.unboundedTail && resolved?.selected?.failureKind !== 'implementation-gap' &&
            resolved?.selected?.counts?.length === 1 ? resolved.selected.counts[0] : undefined;
        const forms = keywordManagerCatalogNativeFormRules(keyword);
        let code = result.inputFormResolution?.status === 'ambiguous' ? 'ambiguous' : 'evidence';
        if (code !== 'ambiguous' && resolved) {
            code = !resolved.reading.kind || resolved.reading.readInputFailure || resolved.selected?.failureKind === 'implementation-gap' ? 'evidence' :
                Number.isInteger(expected) && expected !== records.length ? expected > records.length ? 'missing' : 'extra' : 'control';
        }
        if (code !== 'ambiguous' && Number.isInteger(expected) && expected !== records.length)
            code = expected > records.length ? 'missing' : 'extra';
        else if (code !== 'ambiguous' && resolved?.selected?.unboundedTail &&
            resolved.selected.minimumRecords > records.length) code = 'missing';
        else if (code !== 'ambiguous' && keywordManagerUnverifiedRepeat(keyword, forms)) code = 'repeatUnsupported';
        // On malformed conditional input only the unconditional prefix is independently located.
        const prefix = [];
        if (resolved && binding && !resolved.reading.readInputFailure) {
            if (/_TITLE$/.test(keyword)) prefix.push(0);
            for (const step of binding.steps || []) { if (typeof step !== 'number') break; prefix.push(step); }
        } else if (resolved && nativeSpellingBinding(keyword)?.displayOnly && !resolved.reading.readInputFailure) {
            prefix.push(...(resolved.selected?.current || []).map(record => record.cardIndex));
        }
        const cards = prefix.slice(0, records.length).flatMap((cardIndex, index) => {
            const card = resolved.reading.cards.get(cardIndex);
            if (!card) return [];
            return [{ cardIndex, line: lines[index], editable: false, fields: card.fields.map((field, fieldIndex) => ({
                fieldId: `lspp-input:${keyword.replace(/^\*/, '')}:${binding ? '' : `record:${index}:`}card:${cardIndex}:field:${fieldIndex}`,
                name: field.name, type: String(field.type), position: field.position, width: field.width,
                displayType: field.displayType,
                line: lines[index], value: readNativeFileField(resolved.reading.kind, cardIndex, card.fields,
                    records[index].text, fieldIndex, resolved.reading.readInput),
                visible: true, enabled: true, editable: false,
            })) }];
        });
        const controls = Object.entries(binding?.controls || {}).flatMap(([name, coordinate]: [string, any]) => {
            const card = cards.find(card => card.cardIndex === coordinate.card);
            const field = card?.fields[coordinate.field];
            return field ? [{ name, value: field.value, line: field.line, fieldId: field.fieldId }] : [];
        });
        const countMessage = ['missing', 'extra'].includes(code) && Number.isInteger(expected)
            ? i18n.get('keywordManagerLayout_recordCount').replace('{expected}', String(expected)).replace('{actual}', String(records.length))
            : i18n.get(`keywordManagerLayout_${code}`);
        const requiredCards = (binding?.steps || []).flatMap(step => {
            if (!step.control || !Array.isArray(step.then)) return [];
            const operator = { lt: '<', gt: '>', eq: '=', ne: '≠' }[step.op];
            const condition = `${step.control}${operator}${step.value}`;
            if (!operator || !resolved?.selected?.conditions?.includes(`${condition}: yes`)) return [];
            return step.then.filter(index => typeof index === 'number').map(index => ({ condition,
                fields: (resolved.reading.cards.get(index)?.fields || []).map(field => field.name) }));
        });
        return { cards, selectedFieldId: cards[0]?.fields[0]?.fieldId || null,
            diagnostic: { code, source: 'original', severity: 'warning', blocksApply: true,
                message: countMessage, line: controls[0]?.line ?? keywordLine, actualRecords: records.length,
                ...(Number.isInteger(expected) ? { expectedRecords: expected } : {}), controls,
                conditions: resolved?.selected?.conditions || [], requiredCards },
            unresolvedRecords: records.slice(cards.length).map((record, index) => ({
                line: lines[cards.length + index], text: record.text,
            })) };
    }

    function keywordManagerCatalogSourceRecordCompatible(source, record, staticLayout = false, inputFormat = 'standard') {
        const text = String(source?.text || '');
        const fields = record?.fields || [];
        const format = keywordRecordSerializer.detectRecordFormat(text, inputFormat, fields);
        const geometry = keywordRecordSerializer.formattedFields(fields, text, format);
        if (record.recordMarker && (!text.startsWith(record.recordMarker.value) ||
            keywordRecordSerializer.readRecordField(text, fields, record.recordMarker.fieldIndex, format) !== record.recordMarker.value)) return false;
        if (staticLayout) return format === 'comma'
            ? text.split(',').length <= fields.length
            : !text.slice(Math.max(0, ...geometry.map(field => Number(field.position) + Number(field.width)))).trim();
        return fields.every((field, index) => {
            if (index === record.recordMarker?.fieldIndex) return true;
            const value = format === 'standard'
                ? text.slice(Number(field.position), Number(field.position) + Number(field.width)).trim()
                : keywordRecordSerializer.readRecordField(text, fields, index, format);
            if (!value) return true;
            const type = String(field.type || '').toLowerCase();
            if (Number(field.type) === 0 || type === 'string') return true;
            const parsed = parseNumericInput(value.replace(/[dD]/g, 'e'), { integerOnly: false });
            if (parsed.kind === 'parameter' || parsed.kind === 'expression') return true;
            if (parsed.kind !== 'numeric') return false;
            const integer = Math.abs(Number(field.type)) === 1 || type === 'integer' || type === 'bool';
            return !integer || Number.isInteger(parsed.value);
        });
    }

    function keywordManagerContactPrefixSteps(rule) {
        return rule?.catalogSource?.datasetSha256 === NATIVE_FILE_SOURCE &&
            /^CONTACT_(?!2D(?:_|$))/.test(rule.canonicalKeyword)
            ? keywordSchema.getVerifiedPrefixLayoutSteps(rule.canonicalKeyword, ['ID', 'MPP']) : null;
    }

    function keywordManagerPrefixCardMatches(step, card) {
        const type = value => Number(value) === 0 || value === 'string' ? 'string'
            : Math.abs(Number(value)) === 1 || value === 'integer' ? 'integer' : 'real';
        const fields = card?.fields || [];
        return !!step && fields.length > 0 && step.card.every(expected => {
            const field = fields.find(candidate => Number(candidate.position) === expected.p && Number(candidate.width) === expected.w);
            return field && (step.recordMarker && expected.p === 0 ? field.name === '-' :
                (field.name === expected.n || expected.n === 'HEADING' && field.name === 'TITLE') && type(field.type) === type(expected.t));
        }) && fields.every(field => field.name === '-' || step.card.some(expected =>
            Number(field.position) === expected.p && Number(field.width) === expected.w));
    }

    function keywordManagerContactIdentitySelector(rule, selector) {
        const values = selector.values || [];
        const id = values.find(value => value.value === 'ID' && value.keywordSuffix === '_ID');
        const title = values.find(value => value.value === 'TITLE' && value.keywordSuffix === '_TITLE');
        const step = keywordManagerContactPrefixSteps(rule)?.find(step => step.template === 'contact-id-heading');
        return selector.placement === 'before-base' && values.length === 2 && id?.cards?.length === 1 &&
            title?.cards?.length === 1 && JSON.stringify(id.cards) === JSON.stringify(title.cards) &&
            !!id.cards[0].parserAddress && !!id.cards[0].descriptorAddress && keywordManagerPrefixCardMatches(step, id.cards[0]);
    }

    function keywordManagerCatalogSelectorLayout(rule, keyword, nativeForm, selections, evaluatedRecords = null) {
        const selectors = rule.selectors || [];
        const canonical = String(keyword).replace(/^\*/, '').toUpperCase();
        const recordForCard = (card, identity) => legacyOptionRecord((card.fields || []).map(field => ({
            n: field.name === '-' ? 'UNUSED' : field.name, t: field.type, displayType: field.displayType, p: field.position, w: field.width,
        })), identity, true);
        const selectedBaseCards = new Set<number>(selectors.flatMap(selector => (selector.baseCardIndexes || []).map(Number)));
        const base = evaluatedRecords?.filter(record => Number(record.lsppCardIndex) !== 0 &&
            !selectedBaseCards.has(Number(record.lsppCardIndex))) ||
            (nativeForm.cards || []).filter(card => !selectedBaseCards.has(Number(card.cardIndex))).map(card => ({
                ...recordForCard(card, `lspp-input:${canonical}:card:${card.cardIndex}`), lsppCardIndex: Number(card.cardIndex),
            }));
        const before: any[] = [], after: any[] = [], thermal: any[] = [];
        const prefixSteps = keywordManagerContactPrefixSteps(rule);
        let markerCheck = null;
        for (const selector of [...selectors].sort((a, b) => Number(a.placementOrder || 0) - Number(b.placementOrder || 0))) {
            const controlId = String(selector.controlId || '');
            const value = (selector.values || []).find(candidate => String(candidate.value) === String(selections[controlId] || ''));
            const mpp = selector.placement === 'before-base' && selector.keywordSuffix === '_MPP' && value;
            if (mpp) {
                const step = prefixSteps?.find(step => step.template === 'contact-mpp-2');
                if (!step?.recordMarker || !['MPP1', 'MPP2'].includes(value.value)) return null;
                markerCheck = { index: before.length + 1, value: step.recordMarker.value, present: value.value === 'MPP2' };
            }
            const identity = keywordManagerContactIdentitySelector(rule, selector);
            const records = [];
            for (const [index, card] of (value?.cards || []).entries()) {
                const record: any = recordForCard(card, `lspp-input:${canonical}:selector:${controlId}:card:${index + 1}`);
                if (selector.placement === 'before-base') record.lsppCardIndex = 0;
                else if (card.cardIndex != null) record.lsppCardIndex = Number(card.cardIndex);
                if (mpp || identity) {
                    const step = prefixSteps?.find(step => step.template === (mpp ? `contact-mpp-${index + 1}` : 'contact-id-heading'));
                    if (!keywordManagerPrefixCardMatches(step, card)) return null;
                    record.prefixRole = mpp ? `mpp${index + 1}` : 'identity';
                    if (step.recordMarker) {
                        record.recordMarker = { ...step.recordMarker, fieldIndex: 0, evidenceIds: step.evidenceIds };
                        record.fields[0] = { ...record.fields[0], name: step.recordMarker.value, type: 'string' };
                    }
                }
                records.push(record);
            }
            (selector.placement === 'before-base' ? before : selector.controlId === contactThermalSource().controlId ? thermal : after).push(...records);
        }
        const orthotropic=base.findIndex(record=>record.fields[0]?.name==='FS1_SA');
        const split=orthotropic<0?base.length:orthotropic;
        const mechanical=base.map(record=>prefixSteps?{...record,prefixRole:'base'}:record);
        return { spelling: keywordManagerCatalogSelectorSpelling(rule, selections),
            records: [...before, ...mechanical.slice(0,split), ...thermal, ...mechanical.slice(split), ...after], markerCheck };
    }

    function keywordManagerVerifiedTrailingRepeat(keyword, nativeForm) {
        // The curve point sequence has independent native-format roundtrip fixtures.
        // A compatible numeric row alone is not evidence that an arbitrary card repeats.
        const cards = nativeForm?.cards || [];
        return /^\*?DEFINE_CURVE(?:_TITLE)?$/.test(String(keyword).toUpperCase()) &&
            nativeForm?.catalogSource?.datasetSha256 === NATIVE_FILE_SOURCE &&
            cards.length === 2 && cards[1].fields?.map(field => field.name).join('|') === 'A1|O1';
    }

    function keywordManagerResolveCatalogSelectorState(rule, currentKeyword, block) {
        if (!rule || block?.status !== 'ready') return null;
        const selectors = Array.isArray(rule.selectors) ? rule.selectors : [];
        const combinations = selectors.reduce((states, selector) => {
            const legalValues = getLegalSelectorValues(currentKeyword, selector);
            return states.flatMap(state => legalValues.map(value => ({
                ...state,
                [selector.controlId]: value,
            })));
        }, [{}]);
        let candidates: any[] = [];
        for (const nativeForm of keywordManagerCatalogNativeFormRules(currentKeyword)) {
            for (const selections of combinations) {
                const layout = keywordManagerCatalogSelectorLayout(rule, currentKeyword, nativeForm, selections);
                if (!layout || layout.markerCheck &&
                    String(block.records[layout.markerCheck.index]?.text || '').startsWith(layout.markerCheck.value) !== layout.markerCheck.present) continue;
                if (layout.spelling.replace(/^\*/, '') !==
                    String(currentKeyword || '').toUpperCase().replace(/^\*/, '') &&
                    !equivalentContactThermalSpelling(layout.spelling, currentKeyword)) continue;
                let candidateRecords = expandContactThermalRecords(currentKeyword, layout.records, block.records,
                    block.inputFormat || 'standard', (card, identity) => legacyOptionRecord(card, identity, true),
                    {}, layout.records, block.parameterContext, block.recordLines);
                if (!candidateRecords) continue;
                const isExactLength = candidateRecords.length === block.records.length;
                if (keywordManagerVerifiedTrailingRepeat(currentKeyword, nativeForm) && !isExactLength && candidateRecords.length < block.records.length) {
                    const extra = block.records.length - candidateRecords.length;
                    const repeatAt = candidateRecords.length - 1;
                    const expanded = candidateRecords.flatMap((record, index) => index === repeatAt
                        ? Array.from({ length: extra + 1 }, (_unused, occurrenceIndex) => ({
                            ...record,
                            recordMigrationId: `${record.recordMigrationId}:occurrence:${occurrenceIndex + 1}`,
                            occurrence: { kind: 'exactly-once' },
                            lsppOccurrenceIndex: occurrenceIndex + 1,
                            fields: (record.fields || []).map(field => ({
                                ...field,
                                fieldMigrationId: `${field.fieldMigrationId}:occurrence:${occurrenceIndex + 1}`,
                            })),
                        })) : [record]);
                    if (expanded.length === block.records.length &&
                        expanded.every((record, index) => keywordManagerCatalogSourceRecordCompatible(block.records[index], record))) {
                        candidateRecords = expanded;
                    }
                }
                if (candidateRecords.length !== block.records.length || candidateRecords.some((record, index) =>
                    record.recordMarker && !keywordManagerCatalogSourceRecordCompatible(block.records[index], record,
                        true, block.inputFormat || 'standard'))) continue;
                const compatible = candidateRecords.every((record, index) =>
                    keywordManagerCatalogSourceRecordCompatible(block.records[index], record,
                        keywordManagerStaticLayout(currentKeyword, nativeForm), block.inputFormat || 'standard'));
                candidates.push({ selections, nativeForm, isExactLength, compatible, layout: { ...layout, records: candidateRecords } });
            }
        }
        const hasExact = candidates.some(candidate => candidate.isExactLength);
        if (hasExact) {
            candidates = candidates.filter(candidate => candidate.isExactLength);
        }

        const unique = new Map(candidates.map(candidate => [JSON.stringify({
            selections: candidate.selections,
            form: keywordManagerCatalogFormFingerprint(candidate.nativeForm),
            records: candidate.layout.records.map(record => optionSwitchCardFromRecord(record)),
        }), candidate]));
        // Unique file syntax locates fields even when their values have warnings.
        // Numeric compatibility can eliminate candidates, never manufacture certainty.
        const distinct = [...unique.values()];
        const remaining = distinct.length === 1 ? distinct : distinct.filter(candidate => candidate.compatible);
        return remaining.length === 1 ? remaining[0] : null;
    }

    function keywordManagerInferCatalogSelectorSelections(rule, currentKeyword, _grammar, block) {
        return keywordManagerResolveCatalogSelectorState(rule, currentKeyword, block)?.selections ||
            keywordManagerCatalogExplicitSpellingSelections(rule, currentKeyword) || {};
    }

    function keywordManagerCatalogExplicitSpellingSelections(rule, keyword) {
        const selectors = rule?.selectors || [];
        if (!selectors.length || !selectors.every(selector => selector.placement === 'before-base' &&
            !(selector.baseCardIndexes || []).length && (selector.values || []).every(value => value.keywordSuffix))) return null;
        const states = selectors.reduce((states, selector) => states.flatMap(state =>
            ['', ...selector.values.map(value => value.value)].map(value => ({ ...state, [selector.controlId]: value }))), [{}]);
        const matches = states.filter(state => keywordManagerCatalogSelectorSpelling(rule, state) === keyword);
        return matches.length === 1 ? matches[0] : null;
    }

    return {
        isKeywordManagerUnauditedCatalogAllowed, keywordManagerCatalogCatalogForm,
        keywordManagerCatalogAllowsWrite, keywordManagerCatalogRules, keywordManagerCatalogFormFingerprint,
        keywordManagerCatalogNativeFormRules, keywordManagerCatalogNativeFormRule,
        keywordManagerCatalogEffectiveFormRules, keywordManagerCatalogEquivalentSpellings,
        preserveEquivalentNativeSpelling, keywordManagerCatalogSelectorRule,
        keywordManagerCatalogSelectorSpelling, keywordManagerStaticSource, keywordManagerValueIssue,
        keywordManagerLayoutDiagnostics, keywordManagerUnresolvedSource,
        keywordManagerCatalogSourceRecordCompatible, keywordManagerContactIdentitySelector,
        keywordManagerCatalogSelectorLayout, keywordManagerVerifiedTrailingRepeat,
        keywordManagerResolveCatalogSelectorState, keywordManagerInferCatalogSelectorSelections,
        keywordManagerCatalogExplicitSpellingSelections,
    };
}
