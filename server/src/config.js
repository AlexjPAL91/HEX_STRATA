// Settings come from the environment. See .env.example for every option.
const env = process.env;
const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));

export const config = {
  env: env.NODE_ENV || 'development',
  port: Number(env.PORT || 8080),
  host: env.HOST || '0.0.0.0',
  // On Render, the service's own https address is used when PUBLIC_URL isn't set
  publicUrl: env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:8080',
  databaseUrl: env.DATABASE_URL || 'postgres://axis:strata@localhost:5432/axis',
  databaseSsl: bool(env.DATABASE_SSL, /sslmode=require|neon\.tech/.test(env.DATABASE_URL || '')),
  sessionHours: Number(env.SESSION_HOURS || 12),
  cookieSecure: bool(env.COOKIE_SECURE, env.NODE_ENV === 'production' || !!env.RENDER),
  storageDir: env.STORAGE_DIR || './storage',
  // 'disk' (a folder or volume) or 'database' (file contents in PostgreSQL, for hosts whose disk is wiped on each deploy)
  storageDriver: env.STORAGE_DRIVER || (env.RENDER ? 'database' : 'disk'),
  adminEmail: env.ADMIN_EMAIL || '',
  adminName: env.ADMIN_NAME || 'Strata admin',
  adminPassword: env.ADMIN_PASSWORD || '',
  loadDemoData: bool(env.LOAD_DEMO_DATA, false),
  maxUploadMb: Number(env.MAX_UPLOAD_MB || 250),
  timezone: env.TZ_DEFAULT || 'America/New_York',
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.SMTP_FROM || 'Strata <strata@localhost>',
    secure: bool(env.SMTP_SECURE, false),
  },
  ocrUrl: env.OCR_URL || '',
  // Microsoft Entra ID sign-in (OpenID Connect). Leave MS_CLIENT_ID empty to use passwords only.
  microsoft: {
    tenantId: env.MS_TENANT_ID || '',
    clientId: env.MS_CLIENT_ID || '',
    clientSecret: env.MS_CLIENT_SECRET || '',
    authority: env.MS_AUTHORITY || '',            // only for testing; defaults to login.microsoftonline.com/<tenant>/v2.0
    allowedDomains: (env.MS_ALLOWED_DOMAINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    autoCreate: bool(env.MS_AUTO_CREATE, true),
    groupMap: (() => { try { return JSON.parse(env.MS_GROUP_MAP || '{}'); } catch { return {}; } })(), // { "<group id>": "treasury:approver", "<group id>": "admin" }
    passwordSignIn: bool(env.PASSWORD_SIGN_IN, true),
  },
  // Spark, the company's AI assistant. Strata forwards questions to SPARK_URL with the person's context.
  spark: {
    url: env.SPARK_URL || '',
    apiKey: env.SPARK_API_KEY || '',
    authHeader: env.SPARK_AUTH_HEADER || 'Authorization',
    timeoutMs: Number(env.SPARK_TIMEOUT_MS || 30000),
  },
  schedulerEnabled: bool(env.SCHEDULER_ENABLED, true),
  schedulerIntervalSec: Number(env.SCHEDULER_INTERVAL_SEC || 60),
  webDist: env.WEB_DIST || '../web/dist',
  logLevel: env.LOG_LEVEL || 'info',
};
