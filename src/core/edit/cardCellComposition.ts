const cardCellModel = require('./cardCellModel');

export function readCardCellCompositionText(state, currentLine) {
    const prefix = state.originalLine.slice(0, state.expectedStart);
    const suffix = state.originalLine.slice(state.expectedEnd);
    if (!currentLine.startsWith(prefix) || !currentLine.endsWith(suffix)) {
        return null;
    }
    const end = currentLine.length - suffix.length;
    if (end < prefix.length) return null;
    return currentLine.slice(prefix.length, end);
}

export function planCompositionForCard(card, state, insertedText) {
    if (
        !card ||
        state.fieldIndex < 0 ||
        state.fieldIndex >= card.length ||
        cardCellModel.classifyGrid(state.originalLine, card) !== 'intact'
    ) {
        return null;
    }
    const field = card[state.fieldIndex];
    const containsUnsafeControl =
        /[\t\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(insertedText);
    let insertionBase = state.originalLine;
    let insertionCaret = state.expectedStart;
    if (state.mode === 'Ap' && state.expectedEnd > state.expectedStart) {
        const afterDelete = cardCellModel.applyInCellDelete(
            state.originalLine,
            card,
            state.fieldIndex,
            {
                startChar: state.expectedStart,
                endChar: state.expectedEnd,
                isEmpty: false,
            },
            'right',
        );
        if (!afterDelete) return null;
        insertionBase = afterDelete.line;
        insertionCaret = afterDelete.caretCol;
    }
    const existingValue = cardCellModel.readCellValue(
        insertionBase,
        card,
        state.fieldIndex,
    );
    const blocked =
        containsUnsafeControl ||
        (
            state.mode === 'A'
                ? insertedText.length > field.w
                : existingValue.length + insertedText.length > field.w
        );
    if (blocked) {
        return {
            blocked: true,
            newText: state.originalLine,
            caret: state.expectedStart,
        };
    }

    if (state.mode === 'A') {
        const newText = cardCellModel.writeCellR1(
            state.originalLine,
            card,
            state.fieldIndex,
            insertedText,
        );
        return {
            blocked: false,
            newText,
            caret: cardCellModel.caretAfterCellValue(
                newText,
                card,
                state.fieldIndex,
            ),
        };
    }

    if (!insertedText) {
        return {
            blocked: false,
            newText: insertionBase,
            caret: insertionCaret,
        };
    }
    const inserted = cardCellModel.applyInCellInsert(
        insertionBase,
        card,
        state.fieldIndex,
        insertionCaret,
        insertedText,
    );
    if (!inserted) return null;
    return {
        blocked: false,
        newText: inserted.line,
        caret: inserted.caretCol,
    };
}
