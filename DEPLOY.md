# Deploying Strata

## What you need

- A Linux host or container platform with Docker (2 vCPU, 4 GB RAM is plenty to start; add memory if many people import large spreadsheets).
- PostgreSQL 14 or newer. The bundled `db` service is fine for one server; a managed database (Azure Database for PostgreSQL, Amazon RDS, Cloud SQL) is better for production because of backups and failover.
- HTTPS in front of Strata (a load balancer, Azure Front Door, nginx, Caddy, Traefik).
- An SMTP account for invites, password resets and scheduled reports.

## First start

1. `cp .env.example .env` and set at least `POSTGRES_PASSWORD` (or `DATABASE_URL`), `PUBLIC_URL` (the HTTPS address people will use), `COOKIE_SECURE=true`, and the `SMTP_*` settings.
2. `docker compose up -d --build`. The server applies database migrations on start; several servers starting at once is safe (migrations take a lock).
3. `docker compose exec strata npm run create-admin -- you@company.com "Your Name"`. It asks for a password (12+ characters) or reads `ADMIN_PASSWORD`.
4. Sign in, then **Admin › Users** to invite people and **Admin › Provisioning** to give them areas and roles.

## HTTPS

Strata listens on port 8080 over plain HTTP and trusts `X-Forwarded-*` headers from your proxy. Example Caddyfile:

```
strata.your-company.com {
  reverse_proxy localhost:8080
}
```

With nginx, pass `Host` and `X-Forwarded-Proto`, and raise `client_max_body_size` to match `MAX_UPLOAD_MB`.

## Using your own PostgreSQL

Set `DATABASE_URL` (and `DATABASE_SSL=true` for managed databases), delete the `db` service and its `depends_on` from `docker-compose.yml`. The database user needs to create tables and the `pgcrypto` extension on first start.

## Files

Uploads, imported documents and report outputs are stored under `STORAGE_DIR` (the `storage` volume). Back it up with the database. To use object storage instead, replace `server/src/core/storage.js` (two functions: save and read).

## Optional file readers

The image includes LibreOffice (older Office formats) and Tesseract with Poppler (scanned PDFs and images). To build a smaller image without them, set `OFFICE=0` and/or `OCR=0` in `.env`; Strata then explains in the import screen which formats need them. `OCR_URL` can point at an external OCR service instead.

## Backups

- Database: `docker compose exec db pg_dump -U strata -Fc strata > strata-$(date +%F).dump` daily, or rely on your managed database’s backups. Restore with `pg_restore -d strata --clean`.
- Files: back up the `storage` volume on the same schedule.
- Test a restore regularly.

## Upgrading

`git pull` (or unpack the new release), then `docker compose up -d --build`. Migrations run on start and only move forward; take a database backup first.

## Running more than one server

Point every server at the same database and the same storage. The report scheduler claims due work with row locks, so it can run on every server without sending anything twice. Sessions live in the database, so no sticky sessions are needed.

## Security notes

- Passwords are hashed with bcrypt (cost 12); sessions are random 256-bit tokens stored hashed, in httpOnly SameSite cookies that expire after `SESSION_HOURS` of inactivity.
- Every change needs the `x-axis-csrf` header, which other sites cannot send.
- Sign-in and password links are rate-limited. Suspending a user ends their sessions at once.
- Every change is written to the activity log (Admin › Activity), with the person and IP address.
- Imports are read in the server process; set `MAX_UPLOAD_MB` to the largest file you expect. Malware scanning of uploads should be added at your proxy or storage layer if your policy requires it.

## Microsoft sign-in and automations

- Sign in with Microsoft: [docs/MICROSOFT-SIGN-IN.md](docs/MICROSOFT-SIGN-IN.md).
- Automations run in the server; date-based rules are checked every `SCHEDULER_INTERVAL_SEC` and fire once per record per day. On Render's free plan they only run while Strata is awake (the UptimeRobot ping keeps it awake).

## Health

`GET /api/health` returns 200 when the server and database are up. The Docker image has a health check built in.
