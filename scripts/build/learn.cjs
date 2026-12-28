'use strict';
const fs = require('node:fs');
const path = require('node:path');

const tourMain = [
    '$ DynaSense interactive tour: 50 km/h rigid barrier setup (practice only, not for solving).',
    '*KEYWORD',
    '*TITLE',
    'Rigid Barrier Impact Practice Deck',
    '*PARAMETER',
    'Rshift         150.0Rt_end          0.08',
    '*CONTROL_TERMINATION',
    '$#  endtim    endcyc     dtmin    endeng    endmas     nosol',
    '    &t_end         0       0.0       0.01.000000E8         0',
    '*INCLUDE_TRANSFORM',
    'barrier.k',
    '$#  idnoff    ideoff    idpoff    idmoff    idsoff    idfoff    iddoff',
    '   1000000   1000000   1000000   1000000   1000000   1000000         0',
    '$#  idroff',
    '         0',
    '$#  fctmas    fcttim    fctlen    fcttem   incout1    fctchg',
    '       1.0       1.0       1.0       1.0         1       1.0',
    '$#  tranid',
    '       101',
    '*INCLUDE',
    'transform.k',
    '*INCLUDE',
    'loads.k',
    '*INCLUDE',
    'check.k',
    '*INCLUDE',
    'missing-curves.k',
    '*END',
    '',
].join('\n');

const tourBarrier = [
    '$ Rigid barrier submodel mounted via *INCLUDE_TRANSFORM (IDPOFF = 1000000).',
    '*KEYWORD',
    '*SECTION_SOLID',
    '$#   secid    elform       aet',
    '      2001         1         0',
    '*PART',
    'Rigid Barrier',
    '$#     pid     secid       mid     eosid      hgid      grav    adpopt      tmid',
    '      1001      2001      3001         0         0         0         0         0',
    '*END',
    '',
].join('\n');

const tourTransform = [
    '$ Barrier positioning transformation controlled by master deck parameter &shift.',
    '*KEYWORD',
    '*DEFINE_TRANSFORMATION',
    '$#  tranid',
    '       101',
    '$#  option        a1        a2        a3        a4        a5        a6        a7',
    'TRANSL        &shift       0.0       0.0       0.0       0.0       0.0       0.0',
    '*END',
    '',
].join('\n');

const tourLoads = [
    '$ Rigid barrier prescribed velocity (50 km/h) driving mounted PID 1001001.',
    '*KEYWORD',
    '*BOUNDARY_PRESCRIBED_MOTION_RIGID',
    '$#     pid       dof       vad      lcid        sf       vid     death     birth',
    '   1001001         1         0       201       1.0         01.00000E28       0.0',
    '*END',
    '',
].join('\n');

const tourCurves = [
    '$ Velocity load curve for rigid barrier (50 km/h = 13880 mm/s).',
    '$ Search contrast: 2010 is a comment note, not curve 201.',
    '*KEYWORD',
    '*DEFINE_CURVE',
    '       201         0       1.0       1.0       0.0       0.0         0         0',
    '$#                a1                  o1',
    '                 0.0             13880.0',
    '                0.02             13880.0',
    '                0.08                 0.0',
    '*END',
    '',
].join('\n');

const tourCheck = [
    '$ Pre-submission format check practice (not for solving).',
    '*KEYWORD',
    '*ELEMENT_SOLID',
    '       1       1',
    '',
    '       1       2       3       4       5       6       7       8',
    '*CONTROL_TIMESTEP\t',
    '1,\t0.9,0.0,0.0',
    '*END',
    '',
].join('\n');

const examples = {
    tour: {
        'main.k': tourMain,
        'barrier.k': tourBarrier,
        'transform.k': tourTransform,
        'loads.k': tourLoads,
        'curves.k': tourCurves,
        'check.k': tourCheck,
    },
};

const outDir = path.join(__dirname, '../../out/client/learn');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'examples.json'), JSON.stringify(examples));
