import * as path from 'node:path';
import { identityText } from '../providers/keywordOccurrences';
import { pathAction } from './pathQuickPick';
const i18n = require('../../core/i18n');

/** The include target and the file containing the keyword are distinct locations. */
export function keywordPickLocation(row, local: boolean, directory?: string, target?: string) {
    const identity = row.displayIdentity;
    const name = identity?.path ? path.win32.basename(identity.path) || identity.path
        : identity?.title || identityText(identity) || row.displayName;
    const id = identity?.title && identity.identity;
    const file = path.basename(row.filePath);
    const line = (row.startLine ?? row.lineIndex) + 1;
    const label = row.startLine !== undefined ? row.keyword : name || file;
    const position = local || label === file ? i18n.get('keywordIndexLineShort', line) : `${file}:${line}`;
    const detail = name !== label && name?.length > 36 ? name : undefined;
    const description = [!detail && name !== label && name, id && `${id.field} ${id.value}`, position, target, directory]
        .filter(Boolean).join(' · ');
    return { label, description, detail, ...pathAction(row.filePath, identity?.path) };
}
