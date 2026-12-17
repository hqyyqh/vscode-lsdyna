'use strict';

const {
    assert,
    keywordManagerHelpState
} = require('./optionsFixtures');

module.exports = function registerHelp() {
    describe('keywordManagerHelpState optional and base card field resolution', () => {
        it('resolves DTSTIF help in *CONTACT_AUTOMATIC_SINGLE_SURFACE Optional Card C', () => {
            const model = {
                currentKeyword: '*CONTACT_AUTOMATIC_SINGLE_SURFACE',
                selectedFieldId: 'card-6-field-3',
                managerCards: [
                    {
                        cardIndex: 1,
                        fields: [
                            { fieldId: 'card-1-field-0', name: 'SSID', position: 0, width: 10 },
                            { fieldId: 'card-1-field-1', name: 'MSID', position: 10, width: 10 },
                        ],
                    },
                    {
                        cardIndex: 6,
                        fields: [
                            { fieldId: 'card-6-field-0', name: 'IGAP', position: 0, width: 10 },
                            { fieldId: 'card-6-field-1', name: 'IGNORE', position: 10, width: 10 },
                            { fieldId: 'card-6-field-2', name: 'DPRFAC', position: 20, width: 10 },
                            { fieldId: 'card-6-field-3', name: 'DTSTIF', position: 30, width: 10 },
                            { fieldId: 'card-6-field-4', name: 'EDGEK', position: 40, width: 10 },
                        ],
                    },
                ],
            };

            const help = keywordManagerHelpState(model);
            assert.ok(help, 'help object should exist');
            assert.equal(help.status, 'ready');
            assert.equal(help.name, 'DTSTIF');
            assert.equal(help.fieldId, 'card-6-field-3');
            assert.ok(help.localized && help.localized.includes('适用于 SOFT = 1、SOFT = 2 和 Mortar 接触'),
                `expected Chinese help for DTSTIF, got: ${help.localized}`);
            assert.ok(help.english && help.english.includes('Applies to the SOFT=1 and SOFT=2 and Mortar contacts'),
                `expected English help for DTSTIF, got: ${help.english}`);
        });

        it('resolves base card field SSID and FS correctly', () => {
            const model = {
                currentKeyword: '*CONTACT_AUTOMATIC_SINGLE_SURFACE',
                selectedFieldId: 'card-1-field-0',
                managerCards: [
                    {
                        cardIndex: 1,
                        fields: [
                            { fieldId: 'card-1-field-0', name: 'SSID', position: 0, width: 10 },
                            { fieldId: 'card-1-field-1', name: 'MSID', position: 10, width: 10 },
                        ],
                    },
                ],
            };
            const help = keywordManagerHelpState(model);
            assert.equal(help.status, 'ready');
            assert.equal(help.name, 'SSID');
            assert.ok(help.localized || help.english);
        });

        it('disambiguates identical field names across different cards based on geometry and siblings', () => {
            // IGNORE on Card C (pos 10)
            const modelCardC = {
                currentKeyword: '*CONTACT_AUTOMATIC_SINGLE_SURFACE',
                selectedFieldId: 'card-6-field-1',
                managerCards: [
                    {
                        cardIndex: 6,
                        fields: [
                            { fieldId: 'card-6-field-0', name: 'IGAP', position: 0, width: 10 },
                            { fieldId: 'card-6-field-1', name: 'IGNORE', position: 10, width: 10 },
                            { fieldId: 'card-6-field-2', name: 'DPRFAC', position: 20, width: 10 },
                        ],
                    },
                ],
            };
            const helpCardC = keywordManagerHelpState(modelCardC);
            assert.equal(helpCardC.status, 'ready');
            assert.equal(helpCardC.name, 'IGNORE');
            assert.ok(helpCardC.localized && helpCardC.localized.includes('针对 *CONTACT_AUTOMATIC 选项'),
                `expected Card C IGNORE help, got: ${helpCardC.localized}`);

            // IGNORE on MPP card (pos 0)
            const modelMpp = {
                currentKeyword: '*CONTACT_AUTOMATIC_SINGLE_SURFACE',
                selectedFieldId: 'card-mpp-field-0',
                managerCards: [
                    {
                        cardIndex: 5,
                        fields: [
                            { fieldId: 'card-mpp-field-0', name: 'IGNORE', position: 0, width: 10 },
                            { fieldId: 'card-mpp-field-1', name: 'BCKT', position: 10, width: 10 },
                        ],
                    },
                ],
            };
            const helpMpp = keywordManagerHelpState(modelMpp);
            assert.equal(helpMpp.status, 'ready');
            assert.equal(helpMpp.name, 'IGNORE');
            assert.ok(helpMpp.localized && helpMpp.localized.includes('为该接触对启用'),
                `expected MPP IGNORE help, got: ${helpMpp.localized}`);
        });

        it('resolves TITLE help via HEADING alias in *CONTACT_AUTOMATIC_SINGLE_SURFACE_ID Card 0', () => {
            const model = {
                currentKeyword: '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
                selectedFieldId: 'card-0-field-1',
                managerCards: [
                    {
                        cardIndex: 0,
                        fields: [
                            { fieldId: 'card-0-field-0', name: 'CID', position: 0, width: 10 },
                            { fieldId: 'card-0-field-1', name: 'TITLE', position: 10, width: 70 },
                        ],
                    },
                ],
            };
            const help = keywordManagerHelpState(model);
            assert.equal(help.status, 'ready');
            assert.equal(help.name, 'TITLE');
            assert.ok(help.localized && help.localized.includes('接口描述符'),
                `expected localized help for TITLE via HEADING alias, got: ${help.localized}`);
            assert.ok(help.english && help.english.includes('Interface descriptor'),
                `expected english help for TITLE via HEADING alias, got: ${help.english}`);
        });

        it('gracefully returns status unavailable for nonexistent fields', () => {
            const model = {
                currentKeyword: '*CONTACT_AUTOMATIC_SINGLE_SURFACE',
                selectedFieldId: 'card-1-field-nonexistent',
                managerCards: [
                    {
                        cardIndex: 1,
                        fields: [
                            { fieldId: 'card-1-field-nonexistent', name: 'NON_EXISTENT_FIELD_XYZ', position: 0, width: 10 },
                        ],
                    },
                ],
            };
            const help = keywordManagerHelpState(model);
            assert.equal(help.status, 'unavailable');
            assert.equal(help.reason, 'field-unmatched');
        });
    });
};
