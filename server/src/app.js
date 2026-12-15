import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { pool } from './db.js';
import { HttpError } from './lib/errors.js';
import authRoutes, { loadSession, requireUser, csrfGuard } from './core/auth.js';
import ssoRoutes, { ssoAdminRoutes } from './core/sso.js';
import collabRoutes from './core/collab.js';
import automationRoutes from './core/automations.js';
import workflowRoutes from './core/workflows.js';
import platformRoutes from './core/platform.js';
import reportingRoutes from './reporting/index.js';
import importRoutes from './importer/index.js';
import { MODULES } from './modules/registry.js';
import { lookPublic } from './modules/strata/look.js';
import { agentApi } from './monitor/agents.js';
import chatRoutes from './dex/chat.js';

/** Every route, for the API reference (docs/API.md is generated from this). */
export const routeList = [];

export async function buildApp({ logger = { level: config.logLevel } } = {}) {
  const app = Fastify({ logger, trustProxy: true, bodyLimit: 5 * 1024 * 1024 });
  app.addHook('onRoute', (r) => { if (r.url.startsWith('/api/')) [].concat(r.method).forEach((m) => { if (m !== 'HEAD' && !routeList.some((x) => x[0] === m && x[1] === r.url)) routeList.push([m, r.url]); }); });
  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], styleSrc: ["'self'", "'unsafe-inline'"], fontSrc: ["'self'"], scriptSrc: ["'self'"], connectSrc: ["'self'"] } } });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(multipart, { limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });

  app.addHook('onRequest', loadSession);
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, details: err.details });
    if (err.validation) return reply.status(400).send({ error: 'Some fields aren’t right.', details: err.validation });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    if (err.code === '23505') return reply.status(409).send({ error: 'That already exists.' });
    req.log.error({ err }, 'request failed');
    return reply.status(500).send({ error: 'Something went wrong on our side. It’s been logged.' });
  });

  const health = async () => { await pool.query('SELECT 1'); return { ok: true, version: '1.1.0', app: 'hex' }; };
  app.get('/api/health', health);
  app.get('/health', health); // same path PAL Timeline uses, for keep-awake monitors
  await app.register(authRoutes);
  await app.register(ssoRoutes);
  await app.register(lookPublic);
  // Hex agents authenticate with their own token, not a person's session
  await app.register(agentApi);
  await app.register(chatRoutes);
  // build pipelines report pushes with a shared secret (DEPLOY_WEBHOOK_SECRET)
  await app.register((await import('./monitor/maintenance.js')).deployHook);
  // ETL tools report job runs the same way (JOBS_WEBHOOK_SECRET); public status pages; Acknowledge on a push notification (a signed token, POST only)
  await app.register((await import('./monitor/ops-routes.js')).jobHook);
  await app.register((await import('./monitor/estate.js')).publicStatusRoutes);
  await app.register((await import('./monitor/govern.js')).pushAckRoute);

  // everything else under /api needs a signed-in person and the request header
  await app.register(async (api) => {
    api.addHook('preHandler', requireUser);
    api.addHook('preHandler', csrfGuard);
    const features = await import('./core/features.js');
    api.addHook('preHandler', features.featureGate);
    await api.register(features.default);
    await api.register(platformRoutes);
    await api.register(ssoAdminRoutes);
    await api.register(reportingRoutes);
    await api.register(importRoutes);
    await api.register(collabRoutes);
    await api.register(automationRoutes);
    await api.register(workflowRoutes);
    for (const m of MODULES) if (m.routes) await api.register(m.routes);
  });

  // the web app, with client-side routes falling back to index.html
  const dist = path.resolve(config.webDist);
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    await app.register(fastifyStatic, { root: dist, maxAge: '1h', immutable: false });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/') ? reply.status(404).send({ error: 'Not found.' }) : reply.type('text/html').sendFile('index.html')));
  }
  return app;
}
