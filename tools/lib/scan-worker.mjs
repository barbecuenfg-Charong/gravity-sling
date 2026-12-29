// Worker: simulate a batch of grid cells.
import { parentPort, workerData } from 'node:worker_threads';
import { runCell } from './scan.mjs';

const { items } = workerData;
parentPort.postMessage(items.map(it => runCell(it.level, it.cell)));
