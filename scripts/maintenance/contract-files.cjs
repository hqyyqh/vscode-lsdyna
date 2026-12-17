'use strict';

const fs = require('fs');
const path = require('path');

function decodeUtf8Strict(filePath) {
    return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(filePath));
}

function collectFiles(rootDir, predicate) {
    const result = [];
    if (!fs.existsSync(rootDir)) return result;
    const stack = [rootDir];
    while (stack.length > 0) {
        const current = stack.pop();
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.worktrees') continue;
            const fullPath = path.join(current, entry.name);
            if (entry.isDirectory()) stack.push(fullPath);
            else if (predicate(fullPath)) result.push(fullPath);
        }
    }
    return result.sort();
}

function setDifference(left, right) {
    return [...left].filter(value => !right.has(value)).sort();
}

module.exports = { decodeUtf8Strict, collectFiles, setDifference };
