import * as cellModel from '../../core/edit/cardCellModel';

/** @type {WeakMap<object, number>} */
export const cardCellOwnedEditDepth = new WeakMap();
/** @type {WeakMap<object, { promise: Promise<void>, release: () => void }>} */
export const cardCellPostEditBarriers = new WeakMap();

export function beginCardCellOwnedEdit(document) {
    cardCellOwnedEditDepth.set(document, (cardCellOwnedEditDepth.get(document) || 0) + 1);
}

export function endCardCellOwnedEdit(document) {
    const next = (cardCellOwnedEditDepth.get(document) || 1) - 1;
    if (next > 0) {
        cardCellOwnedEditDepth.set(document, next);
    } else {
        cardCellOwnedEditDepth.delete(document);
    }
}

export function isCardCellOwnedEdit(document) {
    return (cardCellOwnedEditDepth.get(document) || 0) > 0;
}

export function beginCardCellPostEditBarrier(document) {
    let resolveBarrier = () => {};
    const record = {
        promise: new Promise<void>(resolve => {
            resolveBarrier = resolve;
        }),
        release: () => {},
    };
    record.release = () => {
        if (cardCellPostEditBarriers.get(document) === record) {
            cardCellPostEditBarriers.delete(document);
        }
        resolveBarrier();
    };
    cardCellPostEditBarriers.set(document, record);
    return record.release;
}

export function waitForCardCellPostEdit(document) {
    const barrier = document && cardCellPostEditBarriers.get(document);
    return barrier ? barrier.promise : null;
}


export const cardCellTypingSessions = new WeakMap();

export function clearCardCellTypingSession(document) {
    if (document) cardCellTypingSessions.delete(document);
}

export function canContinueCardCellTypingSession(editor, lineNum, fieldIndex, caret) {
    const document = editor?.document;
    const session = document ? cardCellTypingSessions.get(document) : null;
    if (!session || session.editor !== editor) return false;
    if (session.lineNum !== lineNum || session.fieldIndex !== fieldIndex) return false;
    if (session.caret !== caret) return false;
    if (
        Number.isInteger(session.version) &&
        Number.isInteger(document.version) &&
        session.version !== document.version
    ) return false;
    return true;
}

export function rememberCardCellTypingSession(editor, lineNum, fieldIndex, caret, navigating = false) {
    const document = editor?.document;
    if (!document) return;
    cardCellTypingSessions.set(document, {
        editor,
        navigating,
        lineNum,
        fieldIndex,
        caret,
        version: Number.isInteger(document.version) ? document.version : undefined,
    });
}

// Only the active insertion point has affinity. Hover and reference lookups
// at other positions continue to use physical columns.
export function activeCellAtCaret(editor, position, card) {
    const selection = editor?.selection;
    if (!selection?.isEmpty || editor.selections?.length !== 1 ||
        selection.active.line !== position.line || selection.active.character !== position.character) return null;
    const session = cardCellTypingSessions.get(editor.document);
    if (session && canContinueCardCellTypingSession(editor, position.line, session.fieldIndex, position.character)) {
        return session.fieldIndex;
    }
    const text = editor.document.lineAt(position.line).text;
    return text && cellModel.classifyGrid(text, card) === 'intact'
        ? cellModel.fieldIndexForTabNav(text, card, position.character) : null;
}
