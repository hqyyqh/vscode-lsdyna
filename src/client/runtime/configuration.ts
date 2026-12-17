const vscode = require('vscode');

function getLsdynaConfigurationValue(key, defaultValue, resource = undefined) {
    const config = vscode.workspace.getConfiguration('lsdyna', resource);
    if (!config || typeof config.get !== 'function') {
        return defaultValue;
    }
    return config.get(key, defaultValue);
}

export {
    getLsdynaConfigurationValue,
};
