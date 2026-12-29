// Tiny static worker pool (round-robin chunks, one message per worker).
import { Worker } from 'node:worker_threads';
import { cpus } from 'node:os';

function runWorker(file, items) {
  return new Promise((resolve, reject) => {
    const w = new Worker(file.startsWith('file:') ? new URL(file) : file, { workerData: { items } });
    w.on('message', resolve);
    w.on('error', reject);
    w.on('exit', code => { if (code !== 0) reject(new Error('worker exited with ' + code)); });
  });
}

export async function runPool(file, items, n = Math.max(1, cpus().length - 1)) {
  const chunks = Array.from({ length: n }, () => []);
  items.forEach((it, idx) => chunks[idx % n].push(it));
  const parts = await Promise.all(chunks.map(ch => (ch.length ? runWorker(file, ch) : [])));
  return parts.flat();
}
