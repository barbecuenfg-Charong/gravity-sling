// Calibration sweeps: which planet strength / ring size / initial phase gives the widest, most
// forgiving basin? Level designers should not guess these numbers; this tool measures them.
//   node tools/calibrate.mjs l2 [quick] [--mus=2,3,4] [--sois=1.55] [--fuel=10.2]
import { runPool } from './lib/pool.mjs';
import { buildCells, analyseSlice, GS } from './lib/scan.mjs';

const url = new URL('./lib/scan-worker.mjs', import.meta.url).href;
const args = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
  const [k, v] = a.slice(2).split('='); return [k, v];
}));
const quick = process.argv.includes('quick');
const num = (k, d) => (args[k] != null ? Number(args[k]) : d);
const list = (k, d) => (args[k] ? args[k].split(',').map(Number) : d);

export function withJupiter(level, over) {
  return Object.assign({}, level, { custom: Object.assign({}, level.custom, { jupiter: Object.assign({}, GS.CATALOG.jupiter, over) }) });
}

async function run(combos, grid, target) {
  const items = [];
  const { cells, nPhi, nDv } = buildCells(grid);
  for (const c of combos) {
    const level = c.make();
    for (const cell of cells) items.push({ level, cell: Object.assign({ target, key: c.key }, cell) });
  }
  const t0 = Date.now();
  const res = await runPool(url, items);
  const groups = new Map();
  for (const r of res) {
    if (!groups.has(r.key)) groups.set(r.key, []);
    groups.get(r.key).push(r);
  }
  const rows = combos.map(c => {
    const rs = groups.get(c.key).sort((a, b) => a.dv - b.dv || a.phi - b.phi);
    return Object.assign({}, c, analyseSlice(rs, nPhi, nDv));
  });
  return { rows: rows.sort((a, b) => b.robust - a.robust || b.good - a.good), nPhi, nDv, ms: Date.now() - t0 };
}

function print(out, limit = 40) {
  const w = 'key'.padEnd(18);
  console.log(`${w} basin%  robust%  comps largest  parFuel(parPhi,parDv)  classes`);
  for (const r of out.rows.slice(0, limit)) {
    const p = r.par ? `${r.par.fuel.toFixed(2)} (${r.par.phi.toFixed(1)},${r.par.dv.toFixed(2)})`.padEnd(26) : '-'.padEnd(26);
    const cls = Object.entries(r.byClass).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(' ');
    console.log(`${r.key.padEnd(18)} ${(r.basin * 100).toFixed(1).padStart(5)}   ${(r.robustBasin * 100).toFixed(1).padStart(5)}   ${String(r.comps).padStart(5)}  ${String(r.largest).padStart(6)}   ${p} ${cls}`);
  }
}

async function main() {
  const preset = process.argv[2] || 'l2';
  const fuel = num('fuel', 10.2);
  if (preset === 'l2') {
    const phases = list('phases', quick ? [0, 60, 120, 180, 240, 300] : Array.from({ length: 24 }, (_, i) => i * 15));
    const mus = list('mus', [2, 3, 4, 6]);
    const sois = list('sois', [1.55]);
    const base = { id: 'cal', bodies: ['earth', 'mars', 'jupiter'], launch: 'earth', fuel, timeLimit: 14, objective: { type: 'escape' } };
    const combos = [];
    for (const mu of mus) for (const soi of sois) for (const phase of phases) {
      combos.push({ key: `${mu}|${soi}|${phase}`, mu, soi, phase, make: () => withJupiter(Object.assign({}, base, { phases: { jupiter: phase } }), { mu, soi }) });
    }
    const grid = { t0s: [0], phi: { min: -180, max: 175, step: quick ? 10 : 5 }, dv: { min: fuel / 10, max: fuel, step: fuel / 10 } };
    const out = await run(combos, grid, 'jupiter');
    console.log(`L2 sweep: ${combos.length} combos, ${out.nPhi} angles x ${out.nDv} speeds, ${out.rows[0].total} valid cells each, ${out.ms} ms`);
    print(out);
  } else {
    console.error('unknown preset', preset);
  }
}
if (process.argv[1] && process.argv[1].endsWith('calibrate.mjs')) main();
