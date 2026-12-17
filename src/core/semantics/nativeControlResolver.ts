export type NativeParameterContext = {
    readonly documentVersion: number;
    resolve(raw: string, line: number, allowReal?: boolean): { resolved: boolean; value?: number; reasons?: string[] };
};

export function nativeControlResolver(context: NativeParameterContext | undefined, recordLines: number[] = [], allowReal = false) {
    const reasons = new Set<string>();
    return { reasons, resolve(raw: string, row: number): string {
        if (!raw.includes('&') && !raw.trim().startsWith('<')) return raw;
        const result = context?.resolve(raw, recordLines[row], allowReal);
        if (result?.resolved) return String(result.value);
        for (const reason of result?.reasons || ['parameter-context-unavailable']) reasons.add(reason);
        return raw;
    } };
}
