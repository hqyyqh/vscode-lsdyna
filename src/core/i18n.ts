'use strict';

const vscode = require('vscode');

import { manual } from './i18n/manual';
import { keywordOptions } from './i18n/keywordOptions';
import { editing } from './i18n/editing';
import { references } from './i18n/references';
import { project } from './i18n/project';
import { largeFile } from './i18n/largeFile';
import { common } from './i18n/common';

const LOCALES = {
    'zh-cn': {
        ...manual['zh-cn'],
        ...keywordOptions['zh-cn'],
        ...editing['zh-cn'],
        ...references['zh-cn'],
        ...project['zh-cn'],
        ...largeFile['zh-cn'],
        ...common['zh-cn'],
    },
    'en': {
        ...manual['en'],
        ...keywordOptions['en'],
        ...editing['en'],
        ...references['en'],
        ...project['en'],
        ...largeFile['en'],
        ...common['en'],
    },
};

let currentLanguage = 'zh-cn';

function resolveAutoLanguage() {
    const vscodeLanguage = typeof vscode !== 'undefined' && vscode.env && vscode.env.language
        ? String(vscode.env.language).toLowerCase()
        : '';
    return vscodeLanguage.startsWith('zh') ? 'zh-cn' : 'en';
}

function updateLanguage() {
    if (typeof vscode !== 'undefined' && vscode.workspace) {
        const config = vscode.workspace.getConfiguration('lsdyna');
        const configuredLanguage = config && typeof config.get === 'function'
            ? String(config.get('language') || 'auto').trim().toLowerCase()
            : 'auto';
        currentLanguage = configuredLanguage === 'auto' || !Object.prototype.hasOwnProperty.call(LOCALES, configuredLanguage)
            ? resolveAutoLanguage()
            : configuredLanguage;
    }
}

// 首次加载初始化
updateLanguage();

function get(key, ...args) {
    const lang = LOCALES[currentLanguage] || LOCALES['zh-cn'];
    const text = lang[key] || LOCALES['zh-cn'][key] || key;
    if (!args.length) return text;
    return text.replace(/\{(0|[1-9]\d*)\}/g, (placeholder, index) =>
        Number(index) < args.length ? String(args[Number(index)]) : placeholder);
}

module.exports = {
    updateLanguage,
    get,
    getLanguage: () => currentLanguage
};

export {};
