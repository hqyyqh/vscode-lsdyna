import * as fs from 'node:fs';

export async function getIncludeFilePreview(filePath: string, maxLines: number) {
    if (!Number.isFinite(maxLines) || maxLines <= 0 || maxLines > 500) return null;
    const maxBytes = Math.max(4096, Math.floor(maxLines * 120));

    try {
        const buffer = Buffer.alloc(maxBytes);
        const file = await fs.promises.open(filePath, 'r');
        let bytesRead;
        try {
            ({ bytesRead } = await file.read(buffer, 0, maxBytes, 0));
        } finally {
            await file.close();
        }
        if (bytesRead === 0) return null;
        let lines = buffer.toString('utf8', 0, bytesRead).split(/\r?\n/);
        let isTruncated = false;
        if (lines.length > maxLines) {
            lines = lines.slice(0, maxLines);
            isTruncated = true;
        } else if (bytesRead === maxBytes) {
            lines.pop(); // Drop the last incomplete line
            isTruncated = true;
        }
        return { text: lines.join('\n'), truncated: isTruncated };
    } catch {
        return null;
    }
}
