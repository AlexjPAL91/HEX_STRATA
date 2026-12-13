#!/usr/bin/env node
// hex-agent [path/to/hex-agent.json]   (or HEX_AGENT_CONFIG=…; HEX_URL and HEX_TOKEN override the file)
import fs from 'node:fs';
import { createAgent, VERSION } from './agent.js';

const file = process.argv[2] || process.env.HEX_AGENT_CONFIG || 'hex-agent.json';
let cfg;
try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); }
catch (e) { console.error(`hex-agent ${VERSION}: can’t read ${file}: ${e.message}`); process.exit(1); }
if (process.env.HEX_URL) cfg.hexUrl = process.env.HEX_URL;
if (process.env.HEX_TOKEN) cfg.token = process.env.HEX_TOKEN;
// a database URL or password can come from the environment instead of the file: "url": "env:ORDERS_DB_URL", "password": "env:TRSDB_PASSWORD"
for (const d of cfg.databases || []) for (const k of ['url', 'fixUrl', 'password', 'fixPassword']) if (String(d[k] || '').startsWith('env:')) d[k] = process.env[d[k].slice(4)];
const agent = createAgent(cfg, { log: (m) => console.log(`${new Date().toISOString()} ${m}`) });
agent.start();
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { agent.stop(); process.exit(0); });
