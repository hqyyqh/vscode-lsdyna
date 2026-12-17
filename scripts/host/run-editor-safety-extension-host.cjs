'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const { runTests } = require('./vsix-host.cjs');
const {
    createOfficialEdgeCaseCorpus,
} = require("../../test/support/editor-safety/createOfficialCorpus");

const repoRoot = path.resolve(__dirname, "../..");

function right(value, width) {
    return String(value).padStart(width, ' ');
}

function fixed80(values) {
    return Array.from({ length: 8 }, (_, index) => right(values[index] ?? '', 10)).join('');
}

function resolveVSCodeExecutable() {
    if (process.env.VSCODE_EXECUTABLE_PATH) {
        return path.resolve(process.env.VSCODE_EXECUTABLE_PATH);
    }
    if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
        const candidate = path.join(
            process.env.LOCALAPPDATA,
            'Programs',
            'Microsoft VS Code',
            'Code.exe',
        );
        if (fs.existsSync(candidate)) return candidate;
    }
    throw new Error(
        'Set VSCODE_EXECUTABLE_PATH to a VS Code executable for Extension Host tests.',
    );
}

function reserveLoopbackPort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = address && typeof address === 'object' ? address.port : 0;
            server.close(error => {
                if (error) {
                    reject(error);
                } else if (!port) {
                    reject(new Error('Failed to reserve a loopback port for VS Code DevTools'));
                } else {
                    resolve(port);
                }
            });
        });
    });
}

function createFixtureWorkspace(root) {
    fs.mkdirSync(root, { recursive: true });
    fs.copyFileSync(path.join(__dirname, '../../test/fixtures/honeycomb-curve-preview.key'), path.join(root, 'honeycomb-curve-preview.key'));
    fs.writeFileSync(path.join(root, 'rename-alignment.key'), [
        '*PARAMETER_EXPRESSION', 'I lctmcrv  mxcrvid+8', '*CONTROL_TIMESTEP',
        '$   DTINIT    TSSFAC      ISDO    TSLIMT     DT2MS      LCTM     ERODE     MS1ST',
        fixed80(['0.0', '&tssfac', '0', '0.0', '', '&lctmcrv', '1', '0']), '*END', '',
    ].join('\r\n'));
    const nodeLine = [
        right('1', 8),
        right('0.0', 16),
        right('1.0', 16),
        right('-2.5E-3', 16),
        right('0', 8),
        right('0', 8),
    ].join('');
    const nodeLineWithEmptySecondField = [
        right('1', 8),
        ' '.repeat(16),
        right('1.0', 16),
        right('-2.5E-3', 16),
        right('0', 8),
        right('0', 8),
    ].join('');
    const nodeLineWithOnlyFirstField = right('1', 8) + ' '.repeat(nodeLine.length - 8);

    fs.writeFileSync(
        path.join(root, 'fixed.key'),
        `*KEYWORD\r\n*NODE\r\n${nodeLine}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'merge-fields.key'),
        [
            '*KEYWORD',
            '*SET_PART_ADD',
            '$ SET_Dummy',
            right('8100001', 10),
            '  91200001  91200401  91200601  91201101  91201301  92200001  92200401  92200601',
            '  92201101  92201301  93200101  93700101  95200001  95200301     95200       501',
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    const titledSet = fs.readFileSync(path.join(root, 'merge-fields.key'), 'utf8')
        .replace('*SET_PART_ADD', '*SET_PART_LIST_TITLE').replace('$ SET_Dummy', 'SET_Dummy');
    fs.writeFileSync(path.join(root, 'merge-fields-title.key'), titledSet);
    fs.writeFileSync(path.join(root, 'merge-fields-unverified.key'),
        titledSet.replace('*SET_PART_LIST_TITLE', '*TEST_UNKNOWN_FIELD_LAYOUT'));
    fs.writeFileSync(
        path.join(root, 'empty-field-input.key'),
        [
            '*KEYWORD',
            '*SET_PART_ADD',
            '$ SET_Dummy',
            right('8100001', 10),
            '  92201101  92201301  93200101  93700101  95200001  95200301  95200501',
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    const largeNodeRows = 100_010;
    const largeNodeLines = ['*KEYWORD', '*NODE'];
    for (let index = 0; index < largeNodeRows; index++) {
        largeNodeLines.push(nodeLine);
    }
    largeNodeLines.push('*END', '');
    fs.writeFileSync(
        path.join(root, 'large-node-edit.key'),
        largeNodeLines.join('\n'),
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'overlapping-schema.key'),
        [
            '*KEYWORD',
            '*EM_SOLVER_FEMBEM_MONOLITHIC',
            '         1         0     1.0-6     1.0-4       500',
            '         1                   2         3         4',
            '         0',
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'snippet-tab.key'),
        '*KEYWORD\r\n*NODE\r\n\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'renderer-multi.key'),
        `*KEYWORD\r\n*NODE\r\n${nodeLine}\r\n${nodeLine}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'renderer-multi-indented.key'),
        `*KEYWORD\r\n*NODE\r\n    ${nodeLine}\r\n    ${nodeLine}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'fixed-empty-field.key'),
        `*KEYWORD\r\n*NODE\r\n${nodeLineWithEmptySecondField}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'fixed-readonly.key'),
        `*KEYWORD\r\n*NODE\r\n${nodeLine}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'fixed-external-edit.key'),
        `*KEYWORD\r\n*NODE\r\n${nodeLine}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'fixed-stale-nav.key'),
        `*KEYWORD\r\n*NODE\r\n${nodeLine}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'empty-row.key'),
        `*KEYWORD\r\n*NODE\r\n${nodeLineWithOnlyFirstField}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'comma.key'),
        '*KEYWORD\n*NODE\n1,2.0,-3.0,4.0\n*END\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'enter-lf.key'),
        '*KEYWORD\n*NODE\n       1\n*END\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'enter-crlf.key'),
        '*KEYWORD\r\n*NODE\r\n       1\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'enter-multi.key'),
        '*KEYWORD\r\n*NODE\r\n       1\r\n       2\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'option-title-unresolved.key'),
        '*KEYWORD\r\n*MAT_001\r\n       1\r\n\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'option-title.key'),
        `*KEYWORD\r\n*MAT_001\r\n${fixed80([1, 7.85, 210000, 0.3, 0, 0, 0, 0])}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'option-title-other-condition.key'),
        `*KEYWORD\r\n*MAT_001\r\n${fixed80([2, 7.85, 210000, 0.3, 0, 0, 0, 0])}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'option-title-readonly.key'),
        `*KEYWORD\r\n*MAT_001\r\n${fixed80([3, 7.85, 210000, 0.3, 0, 0, 0, 0])}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'option-contact.key'),
        [
            '*KEYWORD',
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            '$#   surfa     surfb  surfatyp  surfbtyp   saboxid   sbboxid      sapr      sbpr',
            fixed80([1, 2, 0, 0, 0, 0, 0, 0]),
            fixed80([0, 0, 0, 0, 0, 0, 0, 0]),
            fixed80([0, 0, 0, 0, 0, 0, 0, 0]),
            '$ engineer comment must stay',
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'rename.key'),
        [
            '*KEYWORD',
            '*PARAMETER',
            'R endtime 1.0',
            '*PARAMETER_EXPRESSION',
            'R dtplot endtime/100.0',
            '*CONTROL_TERMINATION',
            '&endtime',
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'rename-other-version.key'),
        '*KEYWORD\r\n*PARAMETER\r\nR endtime 2.0\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'hover-functional.key'),
        [
            '*KEYWORD',
            '*PARAMETER_MUTABLE_NOECHO_LOCAL',
            'IAB_CD_EF,7',
            '*PARAMETER_EXPRESSION_LOCAL_MUTABLE_NOECHO',
            'IRESULT,AB_CD_EF+1',
            '*CONTROL_TERMINATION',
            '  -&AB_CD_EF',
            '  &UNKNOWN',
            '*INCLUDE',
            'Sub/Part.key',
            '*INCLUDE',
            'missing-hover.key',
            '*NODE',
            nodeLine,
            '*NOT_A_REAL_KEYWORD',
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'official-field-choice.key'),
        [
            '*KEYWORD',
            '*MAT_DAMAGE_1',
            ' '.repeat(80),
            `${'1'.repeat(70)}${right('0', 10)}`,
            ' '.repeat(80),
            ' '.repeat(80),
            ' '.repeat(80),
            ' '.repeat(80),
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.writeFileSync(path.join(root, 'field-comment-title.key'), [
        '*KEYWORD', '*MAT_COHESIVE_MIXED_MODE_ELASTOPLASTIC_RATE_TITLE',
        'CKE_mat_240_Thermal_Structural_Adhesive_2210_failure_scale_2',
        '  46000014   1.94E-9                  1.      1.54      1.46',
        '      16.4                         17.38', '      19.4                          12.2', '*END', '',
    ].join('\r\n'));
    fs.writeFileSync(
        path.join(root, 'keyword-structure-winfrith-missing.key'),
        [
            '*KEYWORD',
            '*MAT_WINFRITH_CONCRETE',
            fixed80([1, 2, 3, 4, 5, 6, 7, 8]),
            fixed80([1, 2, 3, 4, 8, 6, 7, 8]),
            fixed80([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]),
            fixed80([1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8]),
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'title-card-position-conflict.key'),
        [
            '*KEYWORD',
            '*MAT_DAMAGE_1_TITLE',
            '$#     mid        ro         e        pr      sigy      lcss      lcds',
            ' '.repeat(80),
            '$#      q1        c1        q2        c2      epsd    espr/s        dc      flag',
            `${' '.repeat(70)}${right('-1', 10)}`,
            '$#      vk        vm     r00/f     r45/g     r90/h         l         m         n',
            `${' '.repeat(50)}${right('1.5', 10)}${right('1.5', 10)}${right('1.5', 10)}`,
            '$#    aopt    unused    unused      macf',
            `${' '.repeat(30)}${right('1', 10)}`,
            '$#      xp        yp        zp        a1        a2        a3',
            ' '.repeat(80),
            '$#      v1        v2        v3        d1        d2        d3      beta',
            ' '.repeat(80),
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.mkdirSync(path.join(root, 'Sub'), { recursive: true });
    fs.writeFileSync(
        path.join(root, 'Sub', 'Part.key'),
        '*KEYWORD\r\n*NODE\r\n       1\r\n*END\r\n',
        'utf8',
    );
    fs.mkdirSync(path.join(root, 'CaseOnly'), { recursive: true });
    fs.writeFileSync(
        path.join(root, 'CaseOnly', 'Part.key'),
        '*KEYWORD\r\n*NODE\r\n       2\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'include-case.key'),
        '*KEYWORD\r\n*INCLUDE\r\nsub/part.key\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'include-case-continued.key'),
        '*KEYWORD\r\n*INCLUDE\r\nsub/ +\r\npart.key\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'include-case-other-condition.key'),
        '*KEYWORD\r\n*INCLUDE\r\nSub/Part.key\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'include-case-readonly.key'),
        '*KEYWORD\r\n*INCLUDE\r\nsub/part.key\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'include-case-only.key'),
        '*KEYWORD\r\n*INCLUDE\r\ncaseonly/part.key\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'passive.key'),
        '*KEYWORD\n*INCLUDE\nmissing-but-passive.key\n*END\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'completion.key'),
        '*KEYWORD\r\n*INCLUDE\r\nSub/\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'completion-other-condition.key'),
        '*KEYWORD\r\n*INCLUDE\r\nSub/Part.key\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'completion-mixed-cursors.key'),
        '*KEYWORD\r\n*INCLUDE\r\nSub/\r\n$ keep this comment\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'completion-multi-include.key'),
        '*KEYWORD\r\n*INCLUDE\r\nSub/\r\nSub/\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'format-on-save.key'),
        '*KEYWORD\n*NODE\n1 2.0 -3.0 4.0\n*END\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'format-selection.key'),
        [
            '*KEYWORD',
            '*NODE',
            '1 2.0 -3.0 4.0',
            '*INCLUDE',
            'p'.repeat(100),
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'format-selection-overlap.key'),
        [
            '*KEYWORD',
            '*NODE',
            '1 2.0 -3.0 4.0',
            '*INCLUDE',
            'p'.repeat(100),
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'format-selection-other-condition.key'),
        '*KEYWORD\r\n*NODE\r\n9 8.0 7.0 6.0\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'on-blur-active-condition.key'),
        '*KEYWORD\r\n*NODE\r\n1 2 3\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'on-blur-inactive-condition.key'),
        '*KEYWORD\r\n*NODE\r\n4 5 6\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'on-blur-next-condition.key'),
        '*KEYWORD\r\n*NODE\r\n7 8 9\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'on-blur-disabled.key'),
        '*KEYWORD\r\n*NODE\r\n10 11 12\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'on-blur-readonly.key'),
        '*KEYWORD\r\n*NODE\r\n13 14 15\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'on-blur-os-readonly.key'),
        '*KEYWORD\r\n*NODE\r\n14 15 16\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'on-blur-external-change.key'),
        '*KEYWORD\r\n*NODE\r\n16 17 18\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'on-blur-rapid-close.key'),
        '*KEYWORD\r\n*NODE\r\n17 18 19\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'autosave.key'),
        '*KEYWORD\r\n*NODE\r\n18 19 20\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'autosave-other-condition.key'),
        '*KEYWORD\r\n*NODE\r\n21 22 23\r\n*END\r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'plain-notes.txt'),
        'Engineer notes: \r\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'ime-comment.key'),
        '*KEYWORD\r\n$ Engineer note: \r\n*NODE\r\n       1\r\n*END\r\n',
        'utf8',
    );
    // 0 *KEYWORD | 1 *NODE | 2 data(indented) | 3 $col0 | 4 "    $ legacy" | 5 empty | 6 $# header | 7 data | 8 *END
    fs.writeFileSync(
        path.join(root, 'comment-toggle.key'),
        `*KEYWORD\r\n*NODE\r\n${nodeLine}\r\n$ existing\r\n    $ legacy indented\r\n\r\n$#   secid       mid    elform\r\n${nodeLine}\r\n*END\r\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'comment-curve.key'),
        [
            '*DEFINE_CURVE',
            '         3         0 0.0000000 0.0000000 0.0000000 0.0000000',
            '      0.00000000E+00      2.15000000E+02',
            '      4.99999989E-03      3.00000000E+02',
            '      9.99999978E-03      3.40000000E+02',
            '$  add another point -- resolution IS lost when table of curves is used',
            '100. 3400.e+0',
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    fs.writeFileSync(
        path.join(root, 'comment-opaque.key'),
        [
            '*KEYWORD',
            '*COMMENT   *INCLUDE',
            'hidden-child.k',
            '$# hidden header',
            '1,2,3',
            '    *NODE',
            '&HIDDEN',
            '*SET_SEGMENT',
            '$#       sid',
            '       1',
            '*END',
            '',
        ].join('\r\n'),
        'utf8',
    );
    createOfficialEdgeCaseCorpus(path.join(root, 'official-corpus'));
    return root;
}

async function main() {
    const { createTempRun, finishTempRun } = require('./temp-runs.cjs');
    const root = createTempRun('dynasense-editor-safety-');
    const workspaceDir = createFixtureWorkspace(path.join(root, 'workspace'));
    const userDataDir = path.join(root, 'profile');
    const extensionsDir = path.join(root, 'extensions');
    fs.mkdirSync(userDataDir);
    fs.mkdirSync(extensionsDir);
    const locale = process.env.VSCODE_TEST_LOCALE || 'en';
    if (!['en', 'zh-cn'].includes(locale)) throw Error('Unknown host locale');
    if (locale === 'zh-cn' && process.env.LSDYNA_LANGUAGE_EXTENSIONS)
        require('./language-pack.cjs').copyChineseLanguagePack(root, process.env.LSDYNA_LANGUAGE_EXTENSIONS,
            process.env.LSDYNA_LANGUAGE_PACK_CACHE);
    // Built-in chat onboarding can steal focus between an edit and Undo.
    fs.mkdirSync(path.join(userDataDir, 'User'));
    const settings = { 'chat.disableAIFeatures': true };
    if (process.env.LSDYNA_TEST_PLUGIN_LANGUAGE) {
        const language = process.env.LSDYNA_TEST_PLUGIN_LANGUAGE;
        if (!['auto', 'en', 'zh-cn'].includes(language)) throw Error('Unknown plugin language');
        settings['lsdyna.language'] = language;
    }
    fs.writeFileSync(path.join(userDataDir, 'User/settings.json'), JSON.stringify(settings));
    const devToolsPort = await reserveLoopbackPort();
    let passed = false;
    let retainRuntime = false;
    let hostError;

    console.log(`Extension Host fixture: ${workspaceDir}`);
    try {
        await runTests({
            vscodeExecutablePath: resolveVSCodeExecutable(),
            extensionDevelopmentPath: process.env.LSDYNA_EXTENSION_DEVELOPMENT_PATH
                ? path.resolve(process.env.LSDYNA_EXTENSION_DEVELOPMENT_PATH)
                : repoRoot,
            extensionTestsPath: path.join(
                repoRoot,
                "test/host/editor-safety/extension-host/index.js",
            ),
            launchArgs: [
                workspaceDir,
                `--locale=${locale}`,
                '--disable-extensions',
                '--disable-gpu',
                '--disable-workspace-trust',
                '--remote-debugging-address=127.0.0.1',
                `--remote-debugging-port=${devToolsPort}`,
                '--skip-welcome',
                '--skip-release-notes',
                `--user-data-dir=${userDataDir}`,
                `--extensions-dir=${extensionsDir}`,
            ],
            extensionTestsEnv: {
                LSDYNA_CI_FUNCTIONAL_ONLY: process.argv.includes('--ci-functional') ? '1' : process.env.LSDYNA_CI_FUNCTIONAL_ONLY,
                ...(process.argv.includes('--after-ime') ? { LSDYNA_EDITOR_SAFETY_AFTER_IME: '1' } : {}),
                ...(process.argv.includes('--functional') ? { LSDYNA_EDITOR_SAFETY_ONLY: 'functional' } : {}),
                ...(process.argv.includes('--autosave-committed-ime') ? { LSDYNA_EDITOR_SAFETY_ONLY: 'autosave-committed-ime' } : {}),
                LSDYNA_EDITOR_SAFETY_CDP_PORT: String(devToolsPort),
                LSDYNA_EDITOR_SAFETY_WORKSPACE: workspaceDir,
            },
        });
        passed = true;
    } catch (error) {
        hostError = error;
        retainRuntime = Boolean(error.signal || error.runtimeMayBeActive || error.evidenceSaveFailed);
        throw error;
    } finally {
        try {
            fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ passed }));
            console.log(`Editor safety evidence: ${root}`);
        } catch (error) {
            retainRuntime = true;
            console.error(`Editor safety diagnostics could not be saved: ${root}`, error);
            if (hostError) hostError.evidenceError = error;
            throw Object.assign(hostError || error, { evidenceSaveFailed: true });
        } finally {
            if (retainRuntime) {
                finishTempRun(root, { retain: true });
                console.error(`Editor safety runtime reservation retained: ${root}`);
            }
        }
    }
}

module.exports = {
    resolveVSCodeExecutable,
    reserveLoopbackPort,
};

if (require.main === module) {
    main().catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
