// Host readings: CPU, memory, disk and load, from Node's own os and fs modules (Linux, Windows and macOS).
import os from 'node:os';
import fs from 'node:fs';

let last = null;
function cpuTimes() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) { for (const v of Object.values(c.times)) total += v; idle += c.times.idle; }
  return { idle, total };
}
/** Share of CPU in use since the previous call (the first call compares with a short sample). */
export async function cpuPct() {
  if (!last) { last = cpuTimes(); await new Promise((r) => setTimeout(r, 500)); }
  const now = cpuTimes(), d = now.total - last.total, i = now.idle - last.idle;
  last = now;
  return d > 0 ? Math.max(0, Math.min(100, 100 * (1 - i / d))) : null;
}
/** Memory in use: on Linux from MemAvailable (cache counts as free), elsewhere from os.freemem. */
export function memPct() {
  const total = os.totalmem();
  try {
    const m = fs.readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+) kB/);
    if (m) return 100 * (1 - (Number(m[1]) * 1024) / total);
  } catch { /* not Linux */ }
  return 100 * (1 - os.freemem() / total);
}
/** How full the disk holding `path` is. */
export function disk(path) {
  try {
    const s = fs.statfsSync(path);
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    return { diskPct: total ? 100 * (1 - free / total) : null, diskFreeBytes: free };
  } catch { return { diskPct: null, diskFreeBytes: null }; }
}
export async function hostReadings(diskPath) {
  return { at: new Date(), cpuPct: await cpuPct(), memPct: memPct(), ...disk(diskPath), load1: os.platform() === 'win32' ? null : os.loadavg()[0],
    cpus: os.cpus().length, memBytes: os.totalmem(), uptimeSec: os.uptime() };
}
