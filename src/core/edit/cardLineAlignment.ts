const cardCellModel = require('./cardCellModel');

export function extractSmartTokens(text) {
    const trimmed = text.trimStart();
    // Never split a non-whitespace token heuristically. LS-DYNA accepts compact
    // exponents such as `1.0-3` / `2.0+4`; interpreting the sign as an adjacent
    // field silently changes the engineering value. Genuinely concatenated
    // fixed-width values are resolved by their physical columns instead.
    return trimmed.split(/\s+/).filter(t => t.length > 0);
}

export function planAlignedLine(
    text,
    card,
    isFieldHeaderLine = false,
    options = { allowAmbiguousTrailing: false, forceValueOrder: false },
) {
    const originalText = String(text || '');
    const unchanged = () => ({ status: 'unchanged', text: originalText, reason: null });
    const unsafe = reason => ({ status: 'unsafe', text: originalText, reason });
    const completed = alignedText => ({
        status: alignedText === originalText ? 'unchanged' : 'aligned',
        text: alignedText,
        reason: null,
    });

    if (!card || card.length === 0) return unchanged();
    // Inline expressions require comma input; conversion to fixed columns changes their syntax.
    if (!isFieldHeaderLine && /<[^<>]*>/.test(originalText)) return unsafe('inline-expression-format');
    // Conditional/alternative LS-DYNA schemas can describe fields that share
    // the same physical columns.  Reconstructing such a line by value order
    // would silently choose one schema interpretation and can duplicate or
    // move engineering values.  Formatting must therefore fail closed before
    // reading or rewriting any field slices.
    if (!cardCellModel.isSafeCardGeometry(card)) {
        return unsafe('unsafe-card-geometry');
    }

    let processText = originalText;
    let commentPrefix = '';

    if (isFieldHeaderLine) {
        processText = originalText.trimStart();
        const match = processText.match(/^(\$#?)\s*/);
        if (match) {
            commentPrefix = match[1];
            processText = processText.substring(commentPrefix.length).trimStart();
        } else if (processText.startsWith('$')) {
            commentPrefix = '$';
            processText = processText.substring(1).trimStart();
        }
    }

    // Blank physical lines are meaningful editing structure. Formatting them
    // into 72/80-column space walls makes the line look empty while preventing
    // ordinary newline deletion, so preserve the original bytes exactly.
    if (!processText.trim()) return unchanged();

    const hasComma = processText.includes(',');
    let useTokens = false;
    let tokens = [];

    if (hasComma) {
        tokens = processText.split(',').map(t => t.trim());
        useTokens = true;
    } else {
        tokens = extractSmartTokens(processText);

        let hasInvalidInternalSpace = false;
        const totalCardWidth = card[card.length - 1].p + card[card.length - 1].w;
        const isOverflowing = processText.trimEnd().length > totalCardWidth;

        for (let i = 0; i < card.length; i++) {
            const f = card[i];
            if (f.p >= processText.length) break;
            const rawVal = processText.slice(f.p, Math.min(processText.length, f.p + f.w));
            const val = rawVal.trim();
            if (val.length > 0 && /\s/.test(val)) {
                if (f.t !== 'string' && f.t !== 'character') {
                    hasInvalidInternalSpace = true;
                }
            }
        }

        const validPhysValsCount = card.map(f => processText.slice(f.p, f.p + f.w).trim()).filter(v => v.length > 0).length;

        if (
            options.forceValueOrder === true ||
            isFieldHeaderLine ||
            ((hasInvalidInternalSpace || isOverflowing) && tokens.length >= validPhysValsCount)
        ) {
            useTokens = true;
        }
    }

    const physVals = [];
    for (let i = 0; i < card.length; i++) {
        const f = card[i];
        if (f.p >= processText.length) {
            physVals.push('');
            continue;
        }
        const rawVal = processText.slice(f.p, Math.min(processText.length, f.p + f.w));
        physVals.push(rawVal.trim());
    }

    const totalCardWidth = card[card.length - 1].p + card[card.length - 1].w;
    if (!useTokens && processText.slice(totalCardWidth).trim().length > 0) {
        return unsafe('content-after-card');
    }

    if (useTokens) {
        if (tokens.length > card.length) return unsafe('field-count');
        if (
            !isFieldHeaderLine &&
            tokens.length < card.length &&
            options.allowAmbiguousTrailing !== true &&
            !canOmitTrailingFields(card, tokens.length)
        ) {
            return unsafe('ambiguous-field-count');
        }
    }

    const values = card.map((_, i) => {
        if (!useTokens) return physVals[i];
        if (i >= tokens.length) return '';
        return tokens[i];
    });

    const paddedValues = [];
    for (let i = 0; i < card.length; i++) {
        const f = card[i];
        const val = values[i];
        let displayVal = val;

        if (f.n && f.n.startsWith('PRMR')) {
            const match = val.match(/^([a-zA-Z])\s*(.*)$/);
            if (match) {
                const prefix = match[1];
                const name = match[2];
                displayVal = name.length > 0 ? `${prefix} ${name}` : prefix;
            }
        }

        if (isFieldHeaderLine && i === 0 && commentPrefix) {
            const headerValue = f.w >= 40
                ? `${commentPrefix} ${displayVal}`
                : `${commentPrefix}${displayVal}`;
            if (headerValue.length > f.w) return unsafe('field-overflow');

            if (f.w >= 40) {
                paddedValues.push(headerValue.padEnd(f.w, ' '));
            } else {
                const spacesLeft = f.w - commentPrefix.length - displayVal.length;
                paddedValues.push(commentPrefix + ' '.repeat(spacesLeft) + displayVal);
            }
            continue;
        }

        if (displayVal.length > f.w) return unsafe('field-overflow');
        if (isFieldHeaderLine) {
            const left = f.n?.startsWith('PRMR') || f.w >= 40;
            paddedValues.push(left ? displayVal.padEnd(f.w) : displayVal.padStart(f.w));
        } else {
            paddedValues.push(cardCellModel.formatFieldCell(displayVal, f));
        }
    }

    let alignedText = '';
    let prevEnd = 0;

    for (let i = 0; i < card.length; i++) {
        const f = card[i];
        const gap = f.p - prevEnd;
        if (gap > 0) alignedText += useTokens ? ' '.repeat(gap) : originalText.slice(prevEnd, f.p).padEnd(gap);
        alignedText += paddedValues[i];
        prevEnd = f.p + f.w;
    }

    return completed(alignedText.trimEnd());
}

export function alignLineText(text, card, isFieldHeaderLine = false) {
    return planAlignedLine(text, card, isFieldHeaderLine).text;
}

export function planAutomaticAlignment(text, card, isFieldHeaderLine) {
    if (!isFieldHeaderLine && text.trim()) {
        const result = analyzeTabLineInterpretation(text, card);
        if (result.status === 'repairable') return { status: 'aligned', text: result.candidate.text };
        if (result.status !== 'intact') return { status: 'unsafe', text, reason: result.reason };
    }
    return planAlignedLine(text, card, isFieldHeaderLine);
}

export function hasDeclaredDefault(field) {
    return !!field && field.d !== undefined && field.d !== null &&
        (!field.definitionSource || field.definitionSource.alignmentMayOmit === true);
}

export function canOmitTrailingFields(card, valueCount) {
    return valueCount >= 0 &&
        valueCount <= card.length &&
        card.slice(valueCount).every(hasDeclaredDefault);
}

export function parseTabValueOrder(text) {
    const source = String(text || '');
    if (source.includes(',')) {
        return {
            delimiter: 'comma',
            values: source.split(',').map(value => value.trim()),
        };
    }
    return {
        delimiter: 'whitespace',
        values: extractSmartTokens(source),
    };
}

export function analyzeTabLineInterpretation(text, card) {
    const originalText = String(text || '');
    if (!card || card.length === 0) {
        return { status: 'unsafe', reason: 'no-card', candidates: [] };
    }

    // A card with overlapping/invalid field geometry has no unique fixed-grid
    // meaning.  Do not let Tab bypass the cell guard by treating its tokens as
    // a repairable value-order line.
    if (!cardCellModel.isSafeCardGeometry(card)) {
        return { status: 'unsafe', reason: 'unsafe-card-geometry', candidates: [] };
    }
    if (/<[^<>]*>/.test(originalText)) {
        return { status: 'unsafe', reason: 'inline-expression-format', candidates: [] };
    }

    if (cardCellModel.classifyGrid(originalText, card) === 'intact') {
        return { status: 'intact', candidates: [] };
    }

    const parsed = parseTabValueOrder(originalText);
    if (parsed.values.length === 0 || parsed.values.length > card.length) {
        return { status: 'unsafe', reason: 'field-count', candidates: [] };
    }

    const alignment = planAlignedLine(originalText, card, false, {
        allowAmbiguousTrailing: true,
        forceValueOrder: true,
    });
    if (alignment.status === 'unsafe') {
        return { status: 'unsafe', reason: alignment.reason, candidates: [] };
    }

    const candidate = {
        semantic: 'valueOrder',
        text: alignment.text,
        values: parsed.values,
        delimiter: parsed.delimiter,
    };
    const missingRequiredTrailing =
        parsed.values.length < card.length &&
        !canOmitTrailingFields(card, parsed.values.length);

    // Commas explicitly express a free-format style, while omitted required
    // fields could represent either trailing omissions or an internal blank.
    // Both require a human choice before conversion to fixed columns.
    if (parsed.delimiter === 'comma' || missingRequiredTrailing) {
        return {
            status: 'ambiguous',
            reason: parsed.delimiter === 'comma' ? 'free-format-comma' : 'missing-fields',
            candidates: [candidate],
        };
    }

    return { status: 'repairable', candidate, candidates: [candidate] };
}

export function valueOrderFieldIndexAtCaret(text, caretColumn, delimiter) {
    const source = String(text || '');
    const col = Math.max(0, Math.min(source.length, Number(caretColumn) || 0));
    if (delimiter === 'comma') {
        return source.slice(0, col).split(',').length - 1;
    }

    const ranges = [];
    const matcher = /\S+/g;
    let match;
    while ((match = matcher.exec(source)) !== null) {
        ranges.push({ start: match.index, end: match.index + match[0].length });
    }
    if (ranges.length === 0) return 0;
    for (let index = 0; index < ranges.length; index++) {
        if (col <= ranges[index].end) return index;
    }
    return ranges.length - 1;
}
