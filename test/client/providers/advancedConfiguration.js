'use strict';

const {
    assert,
    path,
    vscodeMock
} = require('./advancedFixtures');

module.exports = function registerConfiguration() {
    describe('Dynamic language association', () => {
        it('should change document language to lsdyna if extension matches custom extensions list', async () => {
            const originalTextDocuments = vscodeMock.workspace.textDocuments;
            const originalOnDidOpenTextDocument = vscodeMock.workspace.onDidOpenTextDocument;
            const originalGet = vscodeMock.workspace.getConfiguration;

            const callbacks = [];
            vscodeMock.workspace.onDidOpenTextDocument = (callback) => {
                callbacks.push(callback);
                return { dispose() {} };
            };

            // Mock document matching .asc
            const doc = {
                uri: { fsPath: '/test/file.asc' },
                languageId: 'plaintext'
            };

            vscodeMock.workspace.textDocuments = [doc];

            // Setup configuration mock return for lsdyna.additionalExtensions
            vscodeMock.workspace.getConfiguration = (section) => {
                return {
                    get: (key) => {
                        if (section === 'lsdyna' && key === 'additionalExtensions') {
                            return ['.k', '.key', '.dyna', '.asc'];
                        }
                        if (key === 'language') {
                            return 'en';
                        }
                        return undefined;
                    }
                };
            };

            const extension = require('../../../src/extension');
            const context = { subscriptions: [] };
            await extension.activate(context);

            // Verify doc languageId is set to lsdyna
            assert.equal(doc.languageId, 'lsdyna');

            // Mock opening a new document with configured suffix
            const newDoc = {
                uri: { fsPath: '/test/newfile.asc' },
                languageId: 'plaintext'
            };

            callbacks.forEach(cb => cb(newDoc));
            assert.equal(newDoc.languageId, 'lsdyna');

            // Restore mock
            vscodeMock.workspace.textDocuments = originalTextDocuments;
            vscodeMock.workspace.onDidOpenTextDocument = originalOnDidOpenTextDocument;
            vscodeMock.workspace.getConfiguration = originalGet;
        });
    });

    describe('extension.configureManualsDir command', () => {
        const setup = require('../../../src/manual/manualSetup');
        const { workspace, commands, window } = vscodeMock;
        let original, registeredCallback, infoMsg, errorMsg;
        beforeEach(() => {
            original = {
                choose: setup.chooseManualDirectory,
                getConfiguration: workspace.getConfiguration,
                registerCommand: commands.registerCommand,
                showInformationMessage: window.showInformationMessage,
                showErrorMessage: window.showErrorMessage,
            };
            registeredCallback = undefined;
            infoMsg = errorMsg = '';
            setup.chooseManualDirectory = async () => '/path/to/manuals';
            window.showInformationMessage = async (msg, ...items) => {
                infoMsg = msg;
                return items[0];
            };
            window.showErrorMessage = msg => { errorMsg = msg; };
            commands.registerCommand = (cmd, cb) => {
                if (cmd === 'extension.configureManualsDir') registeredCallback = cb;
                return { dispose() {} };
            };
        });
        afterEach(() => {
            setup.chooseManualDirectory = original.choose;
            workspace.getConfiguration = original.getConfiguration;
            commands.registerCommand = original.registerCommand;
            window.showInformationMessage = original.showInformationMessage;
            window.showErrorMessage = original.showErrorMessage;
        });

        async function configureManuals(update) {
            workspace.getConfiguration = section => ({ ...original.getConfiguration(section), update });
            await require('../../../src/extension').activate({ subscriptions: [] });
            await registeredCallback();
        }

        it('should update manualsDir config globally and show success info', async () => {
            const updates = [];
            await configureManuals(async (...args) => { updates.push(args); });
            assert.deepEqual(updates, [['manualsDir', '/path/to/manuals', vscodeMock.ConfigurationTarget.Global]]);
            assert.ok(infoMsg.includes('/path/to/manuals'));
        });

        it('should show error message if global config update fails', async () => {
            await configureManuals(async () => { throw new Error('Permission Denied'); });
            assert.ok(errorMsg.includes('Permission Denied'));
        });
    });
};
