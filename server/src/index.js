import { buildApp } from './app.js';
import { config } from './config.js';
import { migrate } from './migrate.js';
import { tick } from './reporting/index.js';
import { tickAutomations } from './core/automations.js';
import { pool } from './db.js';
import { registerJob, runJob, purgeJobRuns } from './core/jobs.js';
import { snapshotStats } from './modules/strata/catalog.js';
import { bootstrap } from './bootstrap.js';
import { tick as monitorTick, cleanUp as monitorCleanUp } from './monitor/index.js';
import { learnBaselines } from './monitor/insights.js';
import { rollUp } from './monitor/rollups.js';
import { watchPlans } from './monitor/tuning.js';
import { digestsDue, writeupsDue } from './monitor/automate.js';

const app = await buildApp();
await migrate((m) => app.log.info(m));
await bootstrap(app.log);
await app.listen({ port: config.port, host: config.host });

let timer = null, monTimer = null, hbTimer = null;
if (config.schedulerEnabled) {
  const every = config.schedulerIntervalSec;
  await registerJob('Report scheduler', 'Runs scheduled reports and sends them to people, groups and areas', `Every ${every} s`, every);
  await registerJob('Automation date checks', 'Fires date-based automations, once per record per day', `Every ${every} s`, every);
  await registerJob('Database statistics', 'Records every table’s rows, writes and size for Hex’s growth figures', 'Daily, first check after midnight', 86400);
  await registerJob('Job history clean-up', 'Removes job history older than 30 days', 'Daily', 86400);
  await registerJob('Database monitoring', 'Checks each monitored database when its interval is up, and opens or closes incidents', 'Every 15 s', 15);
  await registerJob('Learning what is normal', 'Works out each monitored database’s normal range per metric and hour of the week, for anomaly alerts and chart bands', 'Hourly', 3600);
  await registerJob('Monitoring clean-up', 'Removes monitoring readings past the retention period', 'Daily', 86400);
  await registerJob('Hourly roll-ups', 'Keeps each metric’s hourly average, low and high for long-range charts', 'Hourly', 3600);
  await registerJob('Plan watch', 'Re-plans the busiest queries on each database and notes plans that changed', 'Hourly', 3600);
  await registerJob('Dex daily digests', 'Sends each person who asked for one their morning digest', 'Hourly', 3600);
  await registerJob('Weekly report', 'Saves last week’s report on Monday morning and sends it to everyone who asked', 'Hourly, sends Mondays after 7 AM', 3600);
  await registerJob('Server key checks', 'Once a day, asks each SFTP server watched from Hex for its SSH key and warns if it differs from the one in the Keyring', 'Hourly', 3600);
  await registerJob('Expiry dates', 'Warns people 30, 14, 7 and 1 days before a certificate, key or password expires, and on the day', 'Hourly', 3600);
  await registerJob('Heartbeat', 'Tells an outside monitoring service every minute that Hex is alive and checking, so someone hears if Hex itself stops', 'Every 60 s', 60);
  await registerJob('Dex incident write-ups', 'Drafts a write-up for each problem that has just been resolved', 'Hourly', 3600);
  let lastDay = null;
  const daily = async () => {
    const day = new Date().toISOString().slice(0, 10);
    if (day === lastDay) return;
    lastDay = day;
    await runJob('Database statistics', snapshotStats);
    await runJob('Job history clean-up', purgeJobRuns);
    await runJob('Monitoring clean-up', monitorCleanUp);
  };
  let lastHour = null;
  const hourly = async () => {
    const h = new Date().toISOString().slice(0, 13); if (h === lastHour) return; lastHour = h;
    await runJob('Learning what is normal', async () => `${await learnBaselines()} baselines updated`);
    await runJob('Hourly roll-ups', async () => `${(await rollUp()).rows} hourly rows`);
    await runJob('Plan watch', async () => `${await watchPlans((m) => app.log.warn(m))} plans changed`);
    await runJob('Dex daily digests', async () => `${await digestsDue(app)} digests sent`);
    await runJob('Dex incident write-ups', async () => `${await writeupsDue()} write-ups drafted`);
    await runJob('Server key checks', async () => { const n = await (await import('./monitor/keyring.js')).hostKeyTick(); return n ? `${n} servers checked` : 'Nothing due'; });
    await runJob('Expiry dates', async () => { const n = await (await import('./monitor/reliability.js')).expiryTick(); return n ? `${n} warnings sent` : 'Nothing due'; });
    await runJob('Weekly report', async () => { const n = await (await import('./monitor/report.js')).weeklyDue(); return n ? `Sent to ${n} people` : 'Nothing due'; });
  };
  const beat = async () => {
    await runJob('Report scheduler', async () => { const r = await tick(app.log); return Array.isArray(r) ? r.length : r; });
    await runJob('Automation date checks', tickAutomations);
    await daily();
    await hourly();
  };
  // monitoring runs on its own faster beat; only failures go into the job history
  monTimer = setInterval(() => runJob('Database monitoring', () => monitorTick(), { history: false }).catch((e) => app.log.error({ err: e }, 'monitoring failed')), 15000);
  // the heartbeat has its own timer, so a stalled monitoring beat can't also silence it (it reports the stall instead)
  const pulse = () => runJob('Heartbeat', async () => (await import('./monitor/reliability.js')).heartbeat(), { history: false }).catch((e) => app.log.error({ err: e }, 'heartbeat failed'));
  hbTimer = setInterval(pulse, 60000);
  setTimeout(pulse, 20000);
  timer = setInterval(() => beat().catch((e) => app.log.error({ err: e }, 'scheduler failed')), every * 1000);
  beat().catch((e) => app.log.error({ err: e }, 'scheduler failed'));
  app.log.info(`report scheduler checks every ${every}s`);
}
const stop = async () => { clearInterval(timer); clearInterval(monTimer); clearInterval(hbTimer); await app.close(); await pool.end(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
