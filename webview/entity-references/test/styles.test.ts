import * as fs from 'node:fs';
import path from 'node:path';

test('preserves sidebar themes, readable scopes and keyboard focus', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/styles.css'), 'utf8');
    expect(css).toMatch(/body\s*\{[^}]*--vscode-sideBar-background[^}]*--vscode-foreground/s);
    expect(css).toMatch(/\.query-editor\s*\{[^}]*--vscode-sideBar-background/s);
    expect(css).not.toMatch(/\.query-editor\s*\{[^}]*position:\s*sticky/s);
    expect(css).not.toMatch(/\.result-content\s*\{[^}]*overflow-y:\s*auto/s);
    expect(css).toContain('--vscode-scrollbarSlider-activeBackground');
    expect(css).toMatch(/\.target-compact-row\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(css).toMatch(/\.result-badge[^}]*overflow-wrap:\s*anywhere/s);
    expect(css).toContain('--vscode-contrastBorder');
    expect(css).not.toMatch(/animation\s*:/);
    expect(css).not.toMatch(/border-left:\s*2px solid var\(--vscode-focusBorder\)/);
    expect(css).not.toMatch(/--vscode-editor-(?:background|foreground)/);
    expect(css).toMatch(/\.icon-button\s*\{[^}]*width:\s*24px[^}]*height:\s*24px/s);
    expect(css).toMatch(/\.reference-icon\s*\{[^}]*width:\s*16px[^}]*height:\s*16px/s);
    expect(css).toMatch(/\.result-row\s*>\s*\.side\s*\{[^}]*opacity:\s*0[^}]*pointer-events:\s*none/s);
    expect(css).toMatch(/\.result-row:hover\s*>\s*\.side[^}]*\.result-row:focus-within\s*>\s*\.side[^}]*\{[^}]*opacity:\s*1[^}]*pointer-events:\s*auto/s);
});
