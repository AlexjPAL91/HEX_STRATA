// Calls to cloud APIs: AWS (Signature Version 4: RDS discovery and S3-compatible archive storage) and Azure
// (Resource Graph for discovery, Cost Management for spend). The network call can be replaced in tests.
import crypto from 'node:crypto';

let http = null;
export const setCloudHttp = (fn) => { http = fn; };
export const cloudFetch = (url, opts) => (http || globalThis.fetch)(url, opts);

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** Sign a request with AWS Signature Version 4. Returns the headers to send. */
export function sigv4({ method = 'GET', url, region, service, accessKey, secretKey, body = '', headers = {}, now = new Date() }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const h = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host: u.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash };
  const names = Object.keys(h).sort();
  const query = [...u.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const path = u.pathname.split('/').map((seg) => enc(decodeURIComponent(seg))).join('/') || '/';
  const canonical = [method, path, query, names.map((n) => `${n}:${h[n]}\n`).join(''), names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac('AWS4' + secretKey, day), region), service), 'aws4_request');
  const sig = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  return { ...h, authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` };
}

const tag = (xml, name) => { const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml); return m ? m[1] : null; };
const blocks = (xml, name) => { const out = []; const re = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'); let m; while ((m = re.exec(xml))) out.push(m[1]); return out; };

const RDS_ENGINE = (e) => (/postgres/.test(e) ? 'postgres' : /sqlserver/.test(e) ? 'sqlserver' : /oracle/.test(e) ? 'oracle' : /mysql|mariadb/.test(e) ? 'mysql' : /docdb/.test(e) ? 'mongodb' : null);

/** AWS: the RDS and Aurora database instances in one region. */
export async function awsRdsInstances({ region, accessKey, secretKey }) {
  const out = [];
  let marker = null;
  for (let page = 0; page < 20; page++) {
    const url = `https://rds.${region}.amazonaws.com/?Action=DescribeDBInstances&Version=2014-10-31${marker ? `&Marker=${encodeURIComponent(marker)}` : ''}`;
    const res = await cloudFetch(url, { headers: sigv4({ url, region, service: 'rds', accessKey, secretKey }) });
    const xml = await res.text();
    if (!res.ok) throw new Error(`AWS answered ${res.status}: ${tag(xml, 'Message') || xml.slice(0, 200)}`);
    for (const b of blocks(xml, 'DBInstance')) {
      const engine = RDS_ENGINE(tag(b, 'Engine') || '');
      if (!engine) continue;
      const ep = tag(b, 'Endpoint') || '';
      out.push({ engine, host: tag(ep, 'Address') || '', port: Number(tag(ep, 'Port')) || null, name: tag(b, 'DBInstanceIdentifier') || '', version: `${tag(b, 'Engine')} ${tag(b, 'EngineVersion') || ''}`.trim(),
        where_: `AWS ${region}`, detail: { class: tag(b, 'DBInstanceClass'), storageGb: Number(tag(b, 'AllocatedStorage')) || null, multiAz: tag(b, 'MultiAZ') === 'true', status: tag(b, 'DBInstanceStatus'), dbName: tag(b, 'DBName') } });
    }
    marker = tag(xml, 'Marker');
    if (!marker) break;
  }
  return out;
}

/** Azure: an access token for the management API with a service principal (client credentials). */
export async function azureToken({ tenant, clientId, secret }) {
  const res = await cloudFetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret, scope: 'https://management.azure.com/.default' }).toString() });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`Azure sign-in failed: ${j.error_description?.split('\r\n')[0] || j.error || res.status}`);
  return j.access_token;
}

const AZ_ENGINE = { 'microsoft.sql/servers/databases': 'sqlserver', 'microsoft.sql/managedinstances': 'sqlserver', 'microsoft.dbforpostgresql/flexibleservers': 'postgres',
  'microsoft.dbformysql/flexibleservers': 'mysql', 'microsoft.documentdb/databaseaccounts': 'mongodb', 'microsoft.sqlvirtualmachine/sqlvirtualmachines': 'sqlserver' };

/** Azure: every database server and database in a subscription, through Resource Graph. */
export async function azureDatabases({ tenant, clientId, secret, subscription }) {
  const token = await azureToken({ tenant, clientId, secret });
  const query = `Resources | where type in~ (${Object.keys(AZ_ENGINE).map((t) => `'${t}'`).join(', ')}) | where name != 'master'
    | project id, name, type, location, resourceGroup, properties, sku`;
  const res = await cloudFetch('https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ subscriptions: [subscription], query, options: { $top: 1000 } }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Azure Resource Graph answered ${res.status}: ${j.error?.message || ''}`);
  return (j.data || []).map((r) => {
    const type = String(r.type).toLowerCase(), engine = AZ_ENGINE[type], p = r.properties || {};
    const server = type === 'microsoft.sql/servers/databases' ? r.id.split('/servers/')[1]?.split('/')[0] : null;
    const host = p.fullyQualifiedDomainName || (server ? `${server}.database.windows.net` : '') || p.documentEndpoint?.replace(/^https?:\/\/|:\d+\/?$/g, '') || '';
    const version = type === 'microsoft.sql/servers/databases' ? 'Azure SQL Database' : type === 'microsoft.sql/managedinstances' ? 'Azure SQL Managed Instance'
      : type === 'microsoft.sqlvirtualmachine/sqlvirtualmachines' ? `SQL Server on Azure VM ${p.sqlImageOffer || ''}`.trim() : `${engine === 'postgres' ? 'PostgreSQL' : engine === 'mysql' ? 'MySQL' : 'Cosmos DB'} ${p.version || ''}`.trim();
    return { engine, host, port: engine === 'sqlserver' ? 1433 : engine === 'postgres' ? 5432 : engine === 'mysql' ? 3306 : engine === 'mongodb' ? 10255 : null, name: r.name,
      version, where_: `Azure ${r.location}`, detail: { resourceId: r.id, resourceGroup: r.resourceGroup, sku: r.sku?.name || null, tier: r.sku?.tier || null } };
  }).filter((x) => x.engine);
}

/** Azure: last month's and this month's cost per resource id, from Cost Management. */
export async function azureCosts({ tenant, clientId, secret, subscription, from, to }) {
  const token = await azureToken({ tenant, clientId, secret });
  const res = await cloudFetch(`https://management.azure.com/subscriptions/${encodeURIComponent(subscription)}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'ActualCost', timeframe: 'Custom', timePeriod: { from: from.toISOString(), to: to.toISOString() },
      dataset: { granularity: 'Monthly', aggregation: { cost: { name: 'Cost', function: 'Sum' } }, grouping: [{ type: 'Dimension', name: 'ResourceId' }] } }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Azure Cost Management answered ${res.status}: ${j.error?.message || ''}`);
  const cols = (j.properties?.columns || []).map((c) => c.name);
  return (j.properties?.rows || []).map((r) => { const o = Object.fromEntries(cols.map((c, i) => [c, r[i]])); return { resourceId: String(o.ResourceId || '').toLowerCase(), month: o.BillingMonth || o.UsageDate, amount: Number(o.Cost), currency: o.Currency || 'USD' }; });
}

/** S3-compatible storage (AWS S3, MinIO, Cloudflare R2, Backblaze B2…): put and get one object. */
export function s3Store({ endpoint, bucket, region = 'us-east-1', accessKey, secretKey }) {
  const base = (endpoint || `https://s3.${region}.amazonaws.com`).replace(/\/+$/, '');
  const url = (key) => `${base}/${encodeURIComponent(bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
  return {
    kind: 's3',
    async put(key, buf) {
      const u = url(key);
      const res = await cloudFetch(u, { method: 'PUT', body: buf, headers: sigv4({ method: 'PUT', url: u, region, service: 's3', accessKey, secretKey, body: buf, headers: { 'content-type': 'application/gzip' } }) });
      if (!res.ok) throw new Error(`Archive storage answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return `s3://${bucket}/${key}`;
    },
    async get(key) {
      const u = url(key);
      const res = await cloudFetch(u, { headers: sigv4({ url: u, region, service: 's3', accessKey, secretKey }) });
      if (!res.ok) throw new Error(`Archive storage answered ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
