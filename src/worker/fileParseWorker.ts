import { parentPort, MessagePort } from 'node:worker_threads';
import { once } from 'node:events';
const { buildFileStructure } = require('../core/scanner/fileIndexBuilder');

// Only the coordinator owns the index database and the project generation.
parentPort.on('message', async ({ file, options, prefix, signal, port }: {
    file: string; options: object; prefix: Uint8Array; signal: SharedArrayBuffer; port: MessagePort
}) => {
    const flag = new Int32Array(signal);
    let batch = [];
    let sentOffsets = 0;
    const flush = async () => {
        if (!batch.length) return;
        const ack = once(port, 'message');
        port.postMessage({ batch }); batch = [];
        await ack;
    };
    try {
        const result = await buildFileStructure(file, {
            ...options, prefix: Buffer.from(prefix),
            cancellationToken: { get isCancellationRequested() { return Atomics.load(flag, 0) !== 0; } },
            onStructureBlock: (block, complete) => batch.push({ block, complete }),
            onIncludePending: (_, entries) => batch.push({ entries }),
            onLargeFileProgress: ({ keywordBlocks, largeFileLineMap, ...progress }) => {
                const { offsets, ...map } = largeFileLineMap;
                batch.push({ progress, map, offsets: offsets.slice(sentOffsets) });
                sentOffsets = offsets.length;
            },
            flushStructure: flush
        });
        await flush();
        // Completed blocks were acknowledged in source order and are already owned by the coordinator.
        const { keywordBlocks, ...metadata } = result;
        port.postMessage({ result: metadata, blockCount: keywordBlocks.length });
    } catch (error) { port.postMessage({ error: { name: error.name, message: error.message } }); }
    finally { port.close(); }
});
