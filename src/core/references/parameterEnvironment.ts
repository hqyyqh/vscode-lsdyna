import { parameterKey } from '../parser/parameterSyntax';
'use strict';

const { evaluateParameterExpression } = require('./parameterExpression');

function createParameterRuntimeState() {
    return {
        globals: new Map(),
        localFrames: [],
        duplicationSeen: false,
        duplicationFlag: 1,
        sawParameterDefinition: false,
        uncertaintyReasons: new Set(),
        globalChanges: [],
    };
}

function enterParameterFile(state, occurrenceId, filePath) {
    state.localFrames.push({
        occurrenceId,
        filePath,
        bindings: new Map(),
    });
}

function leaveParameterFile(state) {
    state.localFrames.pop();
}

function findVisibleLocal(state, name) {
    for (let index = state.localFrames.length - 1; index >= 0; index--) {
        const binding = state.localFrames[index].bindings.get(name);
        if (binding) return binding;
    }
    return null;
}

function getVisibleParameterBinding(state, name) {
    const normalizedName = parameterKey(String(name || ''));
    return findVisibleLocal(state, normalizedName) ||
        state.globals.get(normalizedName) ||
        null;
}

function acceptsDuplicate(state, existing) {
    if (existing && existing.mutableAllowed) return true;
    return state.duplicationFlag === 2 || state.duplicationFlag === 4;
}

function createBinding(event, existing = null, state = null) {
    let evaluated: any = {};
    if (state && ['I', 'R'].includes(event.parameterType) &&
        (event.expression || event.reason === 'parameter-definition-reference-unresolved')) {
        const result = evaluateParameterExpression(event.rawValue,
            name => getVisibleParameterBinding(state, name), { self: event.name });
        if (result.resolved) {
            const integer = event.parameterType === 'I';
            const value = integer ? Math.trunc(result.value) : result.value;
            evaluated = integer && !Number.isSafeInteger(value)
                ? { value: null, valueState: 'unknown', reason: 'parameter-value-unsafe' }
                : { value, valueState: integer ? 'integer' : 'real', reason: null, dependencyDepth: result.dependencyDepth };
        } else evaluated = { value: null, valueState: 'unknown', reason: result.reason };
    }
    return {
        name: event.name,
        rawName: event.rawName,
        parameterType: event.parameterType,
        rawValue: event.rawValue,
        value: event.value,
        valueState: event.valueState,
        reason: event.reason,
        local: event.local,
        mutableAllowed: existing
            ? existing.mutableAllowed
            : event.mutable === true && event.parameterType !== 'C',
        noecho: event.noecho === true,
        parameterUsageType: event.parameterUsageType || null,
        definitionLine: event.lineIndex,
        ...(Number.isInteger(event.startChar) && Number.isInteger(event.length) && event.length > 0 ? {
            definitionStart: event.startChar,
            definitionLength: event.length,
            filePath: state?.localFrames[state.localFrames.length - 1]?.filePath,
            occurrenceId: state?.localFrames[state.localFrames.length - 1]?.occurrenceId,
            sequence: event.sequence,
        } : {}),
        keyword: event.keyword,
        ...evaluated,
    };
}

function applyDefinition(state, event) {
    state.sawParameterDefinition = true;
    const key = parameterKey(event.name);
    if (event.local) {
        const frame = state.localFrames[state.localFrames.length - 1];
        if (!frame) {
            state.uncertaintyReasons.add('parameter-environment-unavailable');
            return;
        }
        const existingLocal = findVisibleLocal(state, key);
        if (existingLocal && !acceptsDuplicate(state, existingLocal)) {
            return;
        }
        frame.bindings.set(key, createBinding(event, existingLocal, state));
        return;
    }

    const existingGlobal = state.globals.get(key) || null;
    if (existingGlobal && !acceptsDuplicate(state, existingGlobal)) {
        return;
    }
    state.globals.set(key, createBinding(event, existingGlobal, state));
    state.globalChanges.push(key);
}

function applyParameterEvent(state, event) {
    if (!event) return;
    if (event.type === 'scope-control') {
        state.uncertaintyReasons.add('parameter-scope-control-unsupported');
        return;
    }
    if (event.type === 'parameter-type') {
        return;
    }
    if (event.type === 'duplication') {
        if (state.duplicationSeen) return;
        state.duplicationSeen = true;
        if (state.sawParameterDefinition) {
            state.uncertaintyReasons.add('parameter-duplication-order-unsupported');
            return;
        }
        if (Number.isInteger(event.dflag) && event.dflag >= 1 && event.dflag <= 5) {
            state.duplicationFlag = event.dflag;
        } else {
            state.uncertaintyReasons.add('parameter-duplication-value-unresolved');
        }
        return;
    }
    if (event.type === 'definition') {
        applyDefinition(state, event);
    }
}

function snapshotVisibleParameterBindings(state) {
    const bindings = new Map(state.globals);
    for (const frame of state.localFrames) {
        for (const [name, binding] of frame.bindings) {
            bindings.set(name, binding);
        }
    }
    return bindings;
}

function resolveIntegerParameter(bindings, name, negated = false, allowRealInteger = false) {
    const binding = bindings && bindings.get(parameterKey(String(name || '')));
    if (!binding || (binding.valueState !== 'integer' && !(allowRealInteger && binding.valueState === 'real')) || !Number.isSafeInteger(binding.value)) {
        return {
            resolved: false,
            binding: binding || null,
            reason: binding && binding.reason || 'parameter-unresolved',
        };
    }
    const value = negated ? -binding.value : binding.value;
    if (!Number.isSafeInteger(value)) {
        return {
            resolved: false,
            binding,
            reason: 'parameter-value-unsafe',
        };
    }
    return {
        resolved: true,
        binding,
        value,
    };
}

function resolveIntegerParameterInput(bindings, input, allowRealInteger = false) {
    if (input?.kind !== 'expression') return resolveIntegerParameter(bindings, input?.name, input?.negated, allowRealInteger);
    const result = evaluateParameterExpression(input.raw.slice(1, -1), name => bindings?.get(parameterKey(name)));
    return result.resolved && !Number.isSafeInteger(result.value)
        ? { resolved: false, reason: 'parameter-value-unsafe' } : result;
}

/** Layout values may be real; this does not relax integer reference IDs. */
function resolveNumericParameter(bindings, name, negated = false) {
    const binding = bindings && bindings.get(parameterKey(String(name || '')));
    if (!binding || !['integer', 'real'].includes(binding.valueState) || !Number.isFinite(binding.value)) {
        return { resolved: false, binding: binding || null, reason: binding?.reason || 'parameter-unresolved' };
    }
    return { resolved: true, binding, value: negated ? -binding.value : binding.value };
}

module.exports = {
    createParameterRuntimeState,
    enterParameterFile,
    leaveParameterFile,
    applyParameterEvent,
    snapshotVisibleParameterBindings,
    getVisibleParameterBinding,
    resolveIntegerParameter,
    resolveIntegerParameterInput,
    resolveNumericParameter,
};

export {};
