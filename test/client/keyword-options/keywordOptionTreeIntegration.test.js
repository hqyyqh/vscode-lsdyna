'use strict';


require('./optionsNative');

describe('persistent official keyword option integration', () => {
    let previousUnaudited;
    before(() => {
        previousUnaudited = process.env.DYNASENSE_ALLOW_UNAUDITED_CATALOG;
        process.env.DYNASENSE_ALLOW_UNAUDITED_CATALOG = '1';
    });
    after(() => {
        if (previousUnaudited === undefined) {
            delete process.env.DYNASENSE_ALLOW_UNAUDITED_CATALOG;
        } else {
            process.env.DYNASENSE_ALLOW_UNAUDITED_CATALOG = previousUnaudited;
        }
    });

    require('./optionsCatalog')();
    require('./optionsSpellings')();
    require('./optionsContact')();
    require('./optionsMaterials')();
    require('./optionsHelp')();
});

require('./optionsBranches');
