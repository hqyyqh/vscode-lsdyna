import * as path from 'path';

export function includeCandidates(fileName, searchPaths) {
    const candidatePaths = [];
    const seen = new Set();
    for (const searchPath of searchPaths) {
        const candidate = path.resolve(searchPath, fileName);
        const key = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
        if (!seen.has(key)) {
            seen.add(key);
            candidatePaths.push(candidate);
        }
    }
    return candidatePaths;
}
