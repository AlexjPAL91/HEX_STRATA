# Hex agent

The Hex agent runs inside a network that Hex can't reach. On a schedule, it:

- checks the databases listed in its config file;
- measures the host it runs on (CPU, memory, disk, load);
- reads new lines from the database logs (errors, warnings and slow statements);

and sends all of it to Hex over HTTPS. It only connects *out* to Hex, so no firewall needs opening inward. **Database passwords stay in its config file on this machine; Hex never sees them.**

## 1. In Hex
1. **Monitoring › Agents › Add an agent.** Name it after where it runs, for example `dc1-agent`, and copy the token. It's shown once; you can issue a new one later.
2. **Monitoring › Monitored databases › Monitor a database.** For each database behind the agent, choose **Connect › Through a Hex agent**, pick the agent, and give the database a name. The agent's config uses the same name.

## 2. On a machine that can reach the databases
Run it in Docker:

```sh
docker build -t hex-agent .
docker run -d --name hex-agent --restart unless-stopped \
  -v /etc/hex-agent.json:/config/hex-agent.json:ro \
  -v /var/log/postgresql:/logs:ro \
  hex-agent
```

Or run it with Node.js 20 or later:

```sh
npm install --omit=dev
node src/index.js /etc/hex-agent.json
```

- **Linux service:** use `hex-agent.service` (systemd).
- **Windows service:** wrap `node src\index.js C:\hex\hex-agent.json` with NSSM or the Task Scheduler, set to start at boot.

## The config file
```json
{
  "hexUrl": "https://hex.example.com",
  "token": "hexa_…",
  "interval": 60,
  "host": true,
  "diskPath": "/var/lib/postgresql",
  "databases": [
    { "target": "orders-prod", "engine": "postgres", "url": "postgres://hex_monitor:PASSWORD@10.0.4.11:5432/orders" },
    { "target": "billing-pg", "url": "env:BILLING_DB_URL" },
    { "target": "TRSDB", "engine": "sqlserver", "host": "sql01.corp.local", "port": 1433, "database": "TRSDB", "user": "hex_monitor", "password": "env:TRSDB_PASSWORD" },
    { "target": "EBSPRD", "engine": "oracle", "host": "ebsdb01", "port": 1521, "database": "EBSPRD", "user": "hex_monitor", "password": "env:EBS_PASSWORD" },
    { "target": "shop", "engine": "mysql", "host": "10.0.4.20", "database": "shop", "user": "hex_monitor", "password": "env:SHOP_PASSWORD" },
    { "target": "IoT telemetry", "engine": "mongodb", "host": "mongo1:27017,mongo2:27017", "database": "iot", "user": "hex_monitor", "password": "env:IOT_PASSWORD", "extra": { "replicaSet": "rs0", "authSource": "admin" } },
    { "target": "PAL_DW", "engine": "snowflake", "host": "myorg-myaccount", "database": "PAL_DW", "user": "hex_monitor", "privateKeyFile": "/etc/hex/hex_key.p8", "extra": { "warehouse": "hex_monitor_wh", "role": "hex_monitor" } }
  ],
  "logs": [
    { "target": "orders-prod", "path": "/logs/postgresql-*.log", "format": "stderr" }
  ]
}
```

- **`target`** is the database's name in Hex.
- **`syntheticOnly`** (optional): `true` for a database this agent only runs synthetic checks against, from its own site (another agent, or Hex, checks it otherwise). It needs the same connection details.
- **Server keys** need the optional `ssh2` package (installed with the agent unless optional packages are skipped). When the Keyring asks this agent to watch an SFTP server, the agent asks the server for its SSH host key once a day, without signing in, and sends back only that public key.
- **Jobs, structure and discovery** need nothing extra: the agent reads SQL Agent, pg_cron or Oracle Scheduler jobs and the database's structure with the monitoring login, and runs discovery scans Hex queues for it. Hourly it also reads what expires (the server's TLS certificate, SQL Server certificates and login password expiry, PostgreSQL VALID UNTIL, Oracle and MySQL password expiry) and sends the dates, never anything secret. For SQL Server login expiry the monitoring login needs VIEW ANY DEFINITION.
- **`fixUrl`** (optional): a second login allowed to make changes, used only for fixes a DBA approved in Hex (cancel a query, vacuum, create an index…). Without it, approved fixes are left for someone to run by hand.
- **`url`** is the connection string, for PostgreSQL. Write `env:NAME` instead to read it from an environment variable.
- **Other engines** (`sqlserver`, `oracle`, `mysql`, `mongodb`, `snowflake`) take `host`, `port` (optional), `database` (Oracle: the service name), `user` and `password` (or `env:NAME`). MongoDB and Snowflake settings go in `extra`, as in the example. For Snowflake, `privateKeyFile` points to the user's private key, so it never sits in the config file. `ssl` is `"prefer"` (default), `"require"`, `"verify"` or `false`.
- **Drivers:** `npm install` installs the drivers for every engine as optional packages. If one fails to install (Oracle's needs nothing extra; it runs in thin mode), only that engine is affected, and Hex shows the agent's message on that database.
- **Fix login** for SQL Server, Oracle and MySQL: `fixUser` and `fixPassword` (or `env:NAME`). Hex doesn't run fixes on MongoDB or Snowflake.
- **`diskPath`** is the disk to measure (default `/`, or `C:\` on Windows).
- **`logs`** lists the log files to read. A path may end in a pattern such as `postgresql-*.log`, and the agent follows the newest matching file.
  - Formats: `stderr`, the default text log (the line prefix must start with a timestamp), or `csv` (`log_destination = 'csvlog'`).
  - For slow statements, set `log_min_duration_statement` in PostgreSQL, for example to `1000` (ms).
- **`HEX_URL` and `HEX_TOKEN`** in the environment override the file.

The monitoring login needs the same grants as for direct monitoring. Hex shows the script under Monitored databases.

## What it sends
| Every `interval` seconds | To |
|---|---|
| Each database's readings: health, sessions, locks, top queries, replication, backups, database load | `POST /api/agent/report` |
| Host CPU, memory, disk and load | `POST /api/agent/host` |

Every 15 seconds, it sends new log lines (errors, warnings, slow statements) to `POST /api/agent/logs`.

It says hello on start and every 10 minutes (`POST /api/agent/hello`). That's how Hex knows its version, its host, and which databases and logs it reads. Hex shows all of this under **Monitoring › Agents**.
