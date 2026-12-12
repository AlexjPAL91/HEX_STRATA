# Put Strata online with GitHub, Render and Neon

GitHub holds the code, **Render** runs it from your repository, **Neon** is the database, and **UptimeRobot** keeps it awake. All four have free plans, and it's the same set-up as Axis, so you already have every account.

| Piece | Service | Free plan notes |
| --- | --- | --- |
| Code | GitHub (private repository is fine) | Render redeploys every time you commit |
| The app | Render (free web service) | Sleeps after 15 minutes with no traffic and takes about a minute to wake. 750 free hours a month covers one service running all the time; with Axis on the free plan too, the two share those hours, so one may need the $7 Starter plan |
| Database | Neon (free Postgres) | 0.5 GB. Use a **new project**, not Axis's database |
| Keep-awake ping | UptimeRobot (free) | Calls `/health` every 5 minutes |

## 1. The code on GitHub

The code is in the `Strata` repository. `render.yaml`, `Dockerfile` and `package-lock.json` sit at the top level, next to the `server` and `web` folders.

## 2. Create the database on Neon

1. neon.com → **New project** → name `strata`, Postgres 16 or newer, the region closest to your Render region.
2. Copy the **connection string**. It looks like `postgres://…neon.tech/neondb?sslmode=require`.

Strata creates its own tables the first time it starts.

## 3. Deploy on Render

1. Render → **+ New** → **Blueprint** → pick the `Strata` repository. (If it isn't listed, use **Configure GitHub access** to add it.)
2. Render reads `render.yaml` and asks for:

| Setting | What to put |
| --- | --- |
| `DATABASE_URL` | The Neon connection string from step 2 |
| `ADMIN_EMAIL` | Your work email. This becomes the first admin account |
| `ADMIN_NAME` | Your name |
| `ADMIN_PASSWORD` | At least 12 characters, mixing letters with numbers or symbols |
| `SMTP_…`, `MS_…` | Leave empty for now |

3. Click **Apply**. The first build takes 5 to 8 minutes. The log ends with `Server listening`.

`LOAD_DEMO_DATA` is `true`, so the first start also loads the sample estate (ten databases, pipelines, backups, sample table catalogs and eight sample people). For a clean start, set it to `false` in Render's **Environment** tab before the first deploy finishes.

## 4. Sign in and set it up

Open the address Render shows (`https://strata-xxxx.onrender.com`) and sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`. With the sample data you can also sign in as `alex.jackson@strata.example` with your `ADMIN_PASSWORD`.

- **Admin › Appearance**: name, logo, colours, and the style of the estate map, table maps and Bedrock dashboard ([APPEARANCE.md](APPEARANCE.md)).
- **Admin › Users**: invite colleagues. Without email set up, the invite link appears on screen; send it yourself.
- **Admin › Access to Strata**: give each person a role: **viewer** (estate and other databases' table maps), **analyst** (also Strata's own database pages) or **DBA** (also loads table catalogs). Admins are DBAs automatically.
- **Strata › Databases**: add your own databases. Each new row appears on the estate map straight away. Then open its table map and use **Load the real catalog**.

## 5. Keep it awake

UptimeRobot → **Add New Monitor** → HTTP(s) → `https://strata-xxxx.onrender.com/health` → every **5 minutes**.

## 6. Email (optional)

Invites, password resets and scheduled reports go out by email once `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` (`Strata <mailbox@your-company.com>`) are set. Until then every message waits in the `outbox` table.

## Updating

Every commit to `main` redeploys. Database changes run as Strata starts and only ever add. To undo an update: Render → **Manual Deploy → Deploy a specific commit**.

## If something goes wrong

- **Build failed:** open the failed deploy's log on Render; send it over.
- **"Exited with status 1" right after start:** usually `DATABASE_URL`. Copy it again from Neon, including `?sslmode=require`.
- **Can't sign in with ADMIN_EMAIL:** the log says `ADMIN_PASSWORD isn't used` when the password doesn't meet the rules. Set a longer one and **Manual Deploy → Restart service**.
- **Signed out straight away:** use the `https://` address.
