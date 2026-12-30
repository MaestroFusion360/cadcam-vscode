import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { LibreDwg } from '@mlightcad/libredwg-web';

const port = parentPort;
if (!port) throw new Error('LibreDWG conversion must run in a worker thread.');
const decoder = await LibreDwg.create(dirname(fileURLToPath(import.meta.url)));
const drawing = decoder.dwg_write_dxf(workerData);
if (!drawing?.length) throw new Error('LibreDWG could not convert the drawing.');
port.postMessage(drawing);
