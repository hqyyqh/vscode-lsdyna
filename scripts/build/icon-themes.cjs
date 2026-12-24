'use strict';

const path = require('node:path');
const { iconThemes, productIconThemes } = require('../../package.json').contributes;
const seti = require('../../images/icons/seti.json');
const publish = require('./publish-files.cjs');

// Seti's extension association otherwise takes precedence over the LS-DYNA language.
delete seti.fileExtensions.key;
delete seti.light.fileExtensions.key;
const assets = '../../../images/icons/';
seti.fonts[0].src[0].path = assets + 'seti.woff';
seti.languageIds.lsdyna = '_dynasense';
seti.light.languageIds.lsdyna = '_dynasense_light';

const glyphs = { 'impact-mesh': '\\e107', 'solid-mesh': '\\e101', 'deformed-mesh': '\\e102', 'core-cube': '\\e108' };
const output = [];
for (const theme of iconThemes) {
    const style = theme.id.slice('dynasense-'.length);
    const product = productIconThemes.find(item => item.id === theme.id);
    for (const mode of ['dark', 'light']) {
        const suffix = style === 'solid-mesh' || style === 'deformed-mesh' ? '-' + mode : '';
        const name = mode === 'light' ? '_dynasense_light' : '_dynasense';
        seti.iconDefinitions[name] = { iconPath: assets + style + suffix + '.svg' };
    }
    output.push({ path: theme.path, bytes: JSON.stringify(seti) }, {
        path: product.path,
        bytes: JSON.stringify({
            fonts: [{ id: 'dynasense', weight: 'normal', style: 'normal',
                src: [{ path: assets + 'dynasense.woff', format: 'woff' }] }],
            iconDefinitions: { 'dynasense-project': { fontCharacter: glyphs[style] } },
        }),
    });
}
publish(output.map(file => ({ ...file, path: path.resolve(__dirname, '../..', file.path) })));
