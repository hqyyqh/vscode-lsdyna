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
        let originalChoose;
        beforeEach(() => { originalChoose = setup.chooseManualDirectory; setup.chooseManualDirectory = async () => '/path/to/manuals'; });
        afterEach(() => { setup.chooseManualDirectory = originalChoose; });
        it('should update manualsDir config globally and show success info', async () => {
            const originalShowOpenDialog = vscodeMock.window.showOpenDialog;
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalShowInformationMessage = vscodeMock.window.showInformationMessage;

            let updateCalled = false;
            let updateKey, updateVal, updateTarget;

            vscodeMock.window.showOpenDialog = async () => [{ fsPath: '/path/to/manuals' }];
            vscodeMock.workspace.getConfiguration = () => ({
                update: async (key, val, target) => {
                    updateCalled = true;
                    updateKey = key;
                    updateVal = val;
                    updateTarget = target;
                }
            });

            let infoMsg = '';
            vscodeMock.window.showInformationMessage = (msg, ...items) => {
                infoMsg = msg;
                if (items.length > 0) {
                    return Promise.resolve(items[0]);
                }
                return Promise.resolve();
            };

            const extension = require('../../../src/extension');

            let registeredCallback;
            const originalRegisterCommand = vscodeMock.commands.registerCommand;
            vscodeMock.commands.registerCommand = (cmd, cb) => {
                if (cmd === 'extension.configureManualsDir') {
                    registeredCallback = cb;
                }
                return { dispose() {} };
            };

            const context = { subscriptions: [] };
            await extension.activate(context);

            if (registeredCallback) {
                await registeredCallback();
            }

            assert.ok(updateCalled);
            assert.equal(updateKey, 'manualsDir');
            assert.equal(updateVal, '/path/to/manuals');
            assert.equal(updateTarget, vscodeMock.ConfigurationTarget.Global);
            assert.ok(infoMsg.includes('/path/to/manuals'));

            // Restore mocks
            vscodeMock.window.showOpenDialog = originalShowOpenDialog;
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            vscodeMock.window.showInformationMessage = originalShowInformationMessage;
            vscodeMock.commands.registerCommand = originalRegisterCommand;
        });

        it('should show error message if global config update fails', async () => {
            const originalShowOpenDialog = vscodeMock.window.showOpenDialog;
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalShowErrorMessage = vscodeMock.window.showErrorMessage;

            vscodeMock.window.showOpenDialog = async () => [{ fsPath: '/path/to/manuals' }];
            vscodeMock.workspace.getConfiguration = () => ({
                update: async () => {
                    throw new Error('Permission Denied');
                }
            });

            let errorMsg = '';
            vscodeMock.window.showErrorMessage = (msg) => {
                errorMsg = msg;
            };
            const originalShowInformationMessage = vscodeMock.window.showInformationMessage;
            vscodeMock.window.showInformationMessage = (msg, ...items) => {
                if (items.length > 0) {
                    return Promise.resolve(items[0]);
                }
                return Promise.resolve();
            };

            const extension = require('../../../src/extension');

            let registeredCallback;
            const originalRegisterCommand = vscodeMock.commands.registerCommand;
            vscodeMock.commands.registerCommand = (cmd, cb) => {
                if (cmd === 'extension.configureManualsDir') {
                    registeredCallback = cb;
                }
                return { dispose() {} };
            };

            const context = { subscriptions: [] };
            await extension.activate(context);

            if (registeredCallback) {
                await registeredCallback();
            }

            assert.ok(errorMsg.includes('Permission Denied'));

            // Restore mocks
            vscodeMock.window.showOpenDialog = originalShowOpenDialog;
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            vscodeMock.window.showErrorMessage = originalShowErrorMessage;
            vscodeMock.window.showInformationMessage = originalShowInformationMessage;
            vscodeMock.commands.registerCommand = originalRegisterCommand;
        });
    });
};
