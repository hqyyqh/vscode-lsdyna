const nativeFileLayout = require('../semantics/catalogNativeFileLayout');

export function nativeRepeatedReferenceReader(layout, keyword, readMode, resolve?) {
    if (layout.keywordPrefixCount) {
        const body = nativeRepeatedReferenceReader({ ...layout, keywordPrefixCount: 0, title: false },
            nativeFileLayout.nativeSpellingBinding(keyword).baseKeyword, readMode, resolve);
        if (!body) return null;
        let ordinal = 0;
        return { next(text, line) {
            if (ordinal++ === 0) return { cardIndex: 0, instanceStart: 0, instanceComplete: true };
            const record = body.next(text, line);
            return record && { ...record, instanceStart: record.instanceStart + 1 };
        }, complete: () => ordinal > 1 && body.complete(), deferredReferences: body.deferredReferences };
    }
    if (layout.kind === 'shell') return nativeFileLayout
        .nativeShellReferenceRecordReader(layout.nativeCards, readMode, layout.title, resolve);
    if (['ordinal-ambient', 'ordinal-d3spcm'].includes(layout.kind)) return nativeFileLayout
        .nativeOrdinalReferenceRecordReader(layout.kind, layout.nativeCards, readMode, layout.title, resolve);
    if (layout.kind === 'contact-optional-records') {
        const { nativeContactOptionalBinding, nativeContactOptionalRecordReader } = require('../semantics/nativeContactOptionalReferences');
        const binding = nativeContactOptionalBinding(layout.rule, keyword);
        const reader = nativeContactOptionalRecordReader(binding);
        return { next(text, line) {
            const record = reader.next(text, line);
            return { ...record, instanceComplete: record.cardIndex === binding.maximumRecords };
        }, complete: reader.complete };
    }
    if (layout.kind === 'ale-trim-records') return nativeFileLayout.nativeAleTrimRecordReader();
    if (layout.kind === 'ale-motion-single') return nativeFileLayout.nativeAleMotionRecordReader();
    if (layout.kind === 'controlled-reference-records') return nativeFileLayout
        .nativeControlledReferenceRecordReader(keyword, layout.nativeCards, readMode, resolve);
    return layout.hlcTail ? nativeFileLayout
        .nativeSoilPileRecordReader(keyword, layout.nativeCards, readMode, resolve) : null;
}

export function nativeRepeatedReferenceRecord(layout, ordinal, title, text = '') {
    if (layout.keywordPrefixCount) {
        if (ordinal === 1) return { cardIndex: 0, instanceStart: 0 };
        const record = nativeRepeatedReferenceRecord({ ...layout, keywordPrefixCount: 0 }, ordinal - 1, false, text);
        return record && { ...record, instanceStart: record.instanceStart + 1 };
    }
    title = layout.title ?? title;
    if (layout.cardSequence) return { cardIndex: ordinal <= Number(title) ? 0 :
        layout.cardSequence[ordinal - Number(title) - 1] || 0, instanceStart: 0, key: `record:${ordinal}` };
    if (!layout.repeatedTail) return nativeFileLayout
        .nativeFixedFileRecord(layout.kind, ordinal, title, layout.cardCount);
    const bodyOrdinal = ordinal - Number(title);
    const headerCount = layout.repeatedTail - 1;
    const cardIndex = bodyOrdinal <= 0 ? 0 : bodyOrdinal <= headerCount ? bodyOrdinal : layout.kind.startsWith('set-general-')
        ? nativeFileLayout.nativeSetGeneralRecordCard(layout.kind, text)
        : layout.repeatedTail + (bodyOrdinal - headerCount - 1) % layout.tailCardCount;
    return cardIndex === null ? null : { cardIndex, instanceStart: bodyOrdinal <= headerCount ? 0 :
        headerCount + Math.floor((bodyOrdinal - headerCount - 1) / layout.tailCardCount) * layout.tailCardCount,
        tail: bodyOrdinal > headerCount };
}
