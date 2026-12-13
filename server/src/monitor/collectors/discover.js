// Network discovery: try the usual database ports on a range of addresses and ask whatever answers what it is.
// Each probe is one short TCP conversation that a database expects from any client before sign-in; nothing signs in.
// Hex runs it from its own network, or an agent runs it inside the network it sits in. This file is the same in both.
import net from 'node:net';

export const PORTS = { 5432: 'postgres', 1433: 'sqlserver', 1521: 'oracle', 3306: 'mysql', 27017: 'mongodb' };
export const MAX_HOSTS = 4096;

/** Expand "10.0.4.0/24", "10.0.4.7" or "10.0.4.10-10.0.4.40" into addresses. */
export function expand(ranges) {
  const out = [];
  const toInt = (ip) => { const p = ip.split('.').map(Number); if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) throw new Error(`“${ip}” isn’t an IPv4 address.`); return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]; };
  const toIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  for (const raw of ranges) {
    const r = String(raw).trim();
    if (!r) continue;
    let lo, hi;
    if (r.includes('/')) {
      const [ip, bits] = r.split('/'); const b = Number(bits);
      if (!Number.isInteger(b) || b < 20 || b > 32) throw new Error(`“${r}”: use a range of /20 or smaller (at most 4,096 addresses).`);
      const mask = b === 32 ? 0xffffffff : (~((1 << (32 - b)) - 1)) >>> 0;
      lo = (toInt(ip) & mask) >>> 0; hi = (lo + 2 ** (32 - b) - 1) >>> 0;
      if (b <= 30) { lo += 1; hi -= 1; } // leave out the network and broadcast addresses
    } else if (r.includes('-')) { const [a, b] = r.split('-').map((s) => s.trim()); lo = toInt(a); hi = toInt(b); if (hi < lo) throw new Error(`“${r}” runs backwards.`); }
    else { lo = hi = toInt(r); }
    for (let n = lo; n <= hi; n++) { out.push(toIp(n)); if (out.length > MAX_HOSTS) throw new Error(`That’s more than ${MAX_HOSTS.toLocaleString('en-US')} addresses; scan a smaller range.`); }
  }
  return [...new Set(out)];
}

/** One TCP conversation: send `hello` (if any), collect what comes back until `done(buf)` or the timeout. */
function talk(host, port, hello, done, ms) {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0), opened = false, settled = false;
    const s = net.connect({ host, port });
    const finish = (v) => { if (settled) return; settled = true; s.destroy(); resolve(v); };
    s.setTimeout(ms, () => finish({ open: opened, data: buf }));
    s.on('connect', () => { opened = true; if (hello) s.write(hello); });
    s.on('data', (d) => { buf = Buffer.concat([buf, d]); if (done(buf)) finish({ open: true, data: buf }); });
    s.on('error', () => finish({ open: opened, data: buf }));
    s.on('close', () => finish({ open: opened, data: buf }));
  });
}

const PROBES = {
  // PostgreSQL answers an SSL request with one byte: S or N
  async postgres(host, port, ms) {
    const r = await talk(host, port, Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]), (b) => b.length >= 1, ms);
    if (!r.open) return null;
    return r.data.length >= 1 && (r.data[0] === 0x53 || r.data[0] === 0x4e) ? { engine: 'postgres', version: 'PostgreSQL', detail: { tls: r.data[0] === 0x53 } } : { engine: null };
  },
  // MySQL and MariaDB greet first: protocol 10, then the version
  async mysql(host, port, ms) {
    const r = await talk(host, port, null, (b) => b.length > 5 && b.indexOf(0, 5) > 0, ms);
    if (!r.open) return null;
    if (r.data.length > 5 && r.data[4] === 10) { const v = r.data.slice(5, r.data.indexOf(0, 5)).toString('latin1'); return { engine: 'mysql', version: /mariadb/i.test(v) ? `MariaDB ${v.replace(/^5\.5\.5-/, '').split('-')[0]}` : `MySQL ${v.split('-')[0]}` }; }
    return { engine: null };
  },
  // SQL Server answers a TDS pre-login with its version
  async sqlserver(host, port, ms) {
    const opts = Buffer.from([0x00, 0x00, 0x0b, 0x00, 0x06, 0x01, 0x00, 0x11, 0x00, 0x01, 0xff, 0x0f, 0x00, 0x07, 0xd0, 0x00, 0x00, 0x02]);
    const pkt = Buffer.concat([Buffer.from([0x12, 0x01, 0x00, 8 + opts.length, 0x00, 0x00, 0x01, 0x00]), opts]);
    const r = await talk(host, port, pkt, (b) => b.length >= 8 && b.length >= b.readUInt16BE(2), ms);
    if (!r.open) return null;
    const d = r.data;
    if (d.length < 8 || d[0] !== 0x04) return { engine: null };
    // the VERSION option points at major, minor, build
    let i = 8, v = null;
    while (i < d.length && d[i] !== 0xff) { const tok = d[i], off = d.readUInt16BE(i + 1); if (tok === 0x00) v = d.slice(8 + off, 8 + off + 4); i += 5; }
    const major = v?.[0];
    const name = { 17: 'SQL Server 2025', 16: 'SQL Server 2022', 15: 'SQL Server 2019', 14: 'SQL Server 2017', 13: 'SQL Server 2016', 12: 'SQL Server 2014', 11: 'SQL Server 2012' }[major];
    return { engine: 'sqlserver', version: v ? `${name || 'SQL Server'} (${v[0]}.${v[1]}.${v.readUInt16BE(2)})` : 'SQL Server' };
  },
  // MongoDB answers the isMaster handshake that every driver sends first
  async mongodb(host, port, ms) {
    const doc = Buffer.from([0x13, 0, 0, 0, 0x10, ...Buffer.from('isMaster'), 0, 1, 0, 0, 0, 0]);
    const ns = Buffer.from('admin.$cmd\0');
    const body = Buffer.concat([Buffer.alloc(4), ns, Buffer.from([0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff]), doc]);
    const head = Buffer.alloc(16); head.writeInt32LE(16 + body.length, 0); head.writeInt32LE(1, 4); head.writeInt32LE(0, 8); head.writeInt32LE(2004, 12);
    const r = await talk(host, port, Buffer.concat([head, body]), (b) => b.length >= 16 && b.length >= b.readInt32LE(0), ms);
    if (!r.open) return null;
    const op = r.data.length >= 16 ? r.data.readInt32LE(12) : 0;
    if (op === 1 || op === 2013) { const m = /maxWireVersion.{1,3}([\x00-\xff])/s.exec(r.data.toString('latin1')); return { engine: 'mongodb', version: 'MongoDB', detail: { wire: m ? m[1].charCodeAt(0) : null } }; }
    return { engine: null };
  },
  // Oracle's listener: an open port is enough to suggest it; Hex confirms when someone adds it
  async oracle(host, port, ms) {
    const r = await talk(host, port, null, () => false, Math.min(ms, 600));
    return r.open ? { engine: 'oracle', version: 'Oracle listener (probably)', detail: { guess: true } } : null;
  },
};

/** Scan addresses and ports. Returns what answered: [{ host, port, engine, version, detail }]. */
export async function scan({ cidrs, ports = Object.keys(PORTS).map(Number), timeoutMs = 1200, concurrency = 64, onProgress = null }) {
  const hosts = expand(cidrs);
  const work = [];
  for (const h of hosts) for (const p of ports) work.push([h, p]);
  const found = [];
  let i = 0, done = 0;
  const one = async () => {
    while (i < work.length) {
      const [host, port] = work[i++];
      const kind = PORTS[port];
      // a known port gets its own probe; an unusual one gets each probe in turn until one recognises it
      const tries = kind ? [kind] : ['postgres', 'mysql', 'sqlserver', 'mongodb'];
      for (const k of tries) {
        const r = await PROBES[k](host, port, timeoutMs).catch(() => null);
        if (!r) break;                  // closed: no point trying the others
        if (r.engine) { found.push({ host, port, engine: r.engine, version: r.version, detail: r.detail || {} }); break; }
      }
      done++;
      if (onProgress && done % 256 === 0) onProgress(done, work.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, work.length) }, one));
  return { hosts: hosts.length, probes: work.length, found };
}
