import { scanOpaqueLineEnds } from '../../core/edit/lineCommentToggle';
import { globalInputFormatFromKeywordLine } from '../../core/parser/inputFormat';
import type { FormattingPlannerDependencies } from './lsdynaFormatting';

export async function firstMode(document, classifyLine, readLine, tick) {
    for (let line = 0; line < document.lineCount; line++) {
        if (classifyLine(line).isKeyword) return globalInputFormatFromKeywordLine(readLine(line));
        await tick();
    }
    return 'standard' as const;
}

export async function checkTargetRegions(document, targets, readLine, checkValid, reject,
    deps: FormattingPlannerDependencies, tick) {
    if (!deps.resolveOpaqueState && !deps.locate) return;
    const entries: { line: number; text: string }[] = [];
    const check = state => {
        if (state === 'opaque') reject('opaque-line');
        if (state !== 'active') reject('opaque-state-unknown');
    };
    for (const range of targets) {
        for (let line = range.start; line <= range.end; line++) {
            const text = readLine(line);
            if (deps.resolveOpaqueState) check(deps.resolveOpaqueState({ line, character: text.length }));
            else entries.push({ line, text });
            await tick();
        }
    }
    if (!entries.length) return;
    const scan = scanOpaqueLineEnds(entries, line => document.lineAt(line).text);
    for (;;) {
        checkValid();
        const step = scan.next();
        if (step.done) {
            for (let i = 0; i < entries.length; i++) check(step.value[i]?.state);
            return;
        }
        await new Promise<void>(resolve => setImmediate(resolve));
    }
}
