// Line icons (24 × 24, drawn with the current text colour) and the rules that pick one for a menu item or module.
const P = {
  home: 'M3 10.5 12 3l9 7.5M5 9.5V21h5v-6h4v6h5V9.5',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.2-4.2',
  menu: 'M4 6h16M4 12h16M4 18h16',
  logout: 'M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  copy: 'M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  check: 'M4 5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM8 12l3 3 5-6',
  approve: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
  calendar: 'M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 10h16M8 3v4M16 3v4',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M18 14a6 6 0 0 1 4 7',
  user: 'M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM4 21a8 8 0 0 1 16 0',
  file: 'M6 3h8l5 5v13H6zM14 3v5h5M9 13h6M9 17h6',
  folder: 'M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  pen: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z',
  key: 'M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM11 11h10M17 11v3M20 11v2',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  truck: 'M2 6h11v10H2zM13 9h4l4 4v3h-8M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  cart: 'M3 4h2l2.5 11h11L21 7H6.5M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM18 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  box: 'M3 7.5 12 3l9 4.5v9L12 21l-9-4.5zM3 7.5 12 12l9-4.5M12 12v9',
  wrench: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z',
  alert: 'M12 3 2 20h20zM12 10v4M12 17h.01',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  database: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  bank: 'M3 9 12 4l9 5M5 10v8M10 10v8M14 10v8M19 10v8M3 20h18',
  money: 'M3 6h18v12H3zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 9v.01M18 15v.01',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  book: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19a2 2 0 0 1 2-2h13',
  clipboard: 'M8 4h8v3H8zM6 5H5v16h14V5h-1M9 12h6M9 16h4',
  briefcase: 'M3 8h18v12H3zM8 8V5h8v3M3 13h18',
  cog: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1',
  layers: 'M12 3 2 8l10 5 10-5zM2 13l10 5 10-5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  pin: 'M12 21s7-6 7-12a7 7 0 0 0-14 0c0 6 7 12 7 12zM12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  plane: 'M10 14 3 12l1-2 7 1 5-6 2 1-3 7 5 3-1 2-6-2-3 4H9z',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  zap: 'M13 2 4 14h7l-1 8 9-12h-7z',
  tag: 'M3 12V3h9l9 9-9 9zM7.5 7.5h.01',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  target: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
  scan: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10',
  flow: 'M5 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM19 17a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7 5h6a4 4 0 0 1 4 4v8',
  ticket: 'M3 7a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v3a2 2 0 0 0 0 4v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a2 2 0 0 0 0-4zM14 6v12',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 3v4M17 5h4',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  back: 'M15 6l-6 6 6 6',
  close: 'M6 6l12 12M18 6L6 18',
  report: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h3',
  chevron: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
};

export function Icon({ name, size = 18, stroke = 1.8, style, className }) {
  const d = P[name] || P.list;
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" style={{ flex: 'none', ...style }}><path d={d} /></svg>
  );
}

// Menu items: the first rule whose words appear in the item's name (or id) picks its icon.
const RULES = [
  [/monitored databases/i, 'database'],
  [/^dashboards$/i, 'grid'], [/^tuning$/i, 'wrench'], [/^fixes$/i, 'approve'], [/config drift/i, 'flow'], [/security signals/i, 'shield'],
  [/runbooks/i, 'book'], [/alert routing/i, 'flow'], [/teams and slack/i, 'link'], [/alerts and digest/i, 'bell'], [/daily digests/i, 'report'], [/^preferences$/i, 'user'],
  [/hex agents/i, 'server'],
  [/live monitor/i, 'pulse'],
  [/pulse|dashboard|bench|switchboard|overview|home|flow\b|desk|today/i, 'pulse'],
  [/scorecard|kpi|metric|executive/i, 'target'],
  [/task|to-?do|backlog|story|stories|sprint/i, 'check'],
  [/approv|sign|consent|attest/i, 'approve'],
  [/calendar|schedule|timeline|gantt|preventive/i, 'calendar'],
  [/notif|alert|reminder/i, 'bell'],
  [/waiting|queue|inbox/i, 'clock'],
  [/document|vault|file|record|evidence|contract|polic|template|clause/i, 'file'],
  [/categor|folder/i, 'folder'],
  [/route|workflow|pipeline|process|lineage|change/i, 'flow'],
  [/report|statement|run(s)?\b|history|log\b|audit|activity/i, 'report'],
  [/import|upload|load/i, 'upload'],
  [/people|user|group|team|staff|employee|talent|applicant|candidate|joiner|leaver|contact|customer/i, 'users'],
  [/person|profile|pref/i, 'user'],
  [/access|role|permission|entitle|licen/i, 'key'],
  [/security|safety|risk|control|incident|threat|ehs|permit/i, 'shield'],
  [/inspect|check|review|test|quality/i, 'clipboard'],
  [/work order|repair|maintenance|equipment|asset|hardware|wrench/i, 'wrench'],
  [/part|stock|inventor|catalog|item|product|software/i, 'box'],
  [/order|purchase|requisition|po\b|buy|cart/i, 'cart'],
  [/supplier|vendor|shipment|freight|deliver|logistic|carrier|transport/i, 'truck'],
  [/bank|account|treasury|loan|debt|hedg/i, 'bank'],
  [/cash|payment|invoice|expense|claim|budget|cost|money|fx|forecast|capital|investment|spend/i, 'money'],
  [/trip|travel|flight/i, 'plane'],
  [/database|table|data|estate|backup|schema|mapper/i, 'database'],
  [/server|service|system|connection|connector|integration|api/i, 'server'],
  [/ticket|request|case|issue/i, 'ticket'],
  [/opportunit|lead|deal|quote|sale|pipeline/i, 'trend'],
  [/plant|site|location|region|map/i, 'pin'],
  [/page|article|knowledge|sop|runbook|guide|almanac|wiki/i, 'book'],
  [/project|program|portfolio|plan/i, 'briefcase'],
  [/label|tag|qr|scan/i, 'scan'],
  [/setting|config|admin|control|module|provision/i, 'cog'],
  [/raid|flag|exception/i, 'flag'],
  [/time|hour/i, 'clock'],
  [/chart|analy|insight|trend/i, 'chart'],
];
export function iconFor(name = '', id = '') {
  for (const [re, icon] of RULES) if (re.test(name) || re.test(id)) return icon;
  return 'list';
}

// Each area or module keeps one colour for its badge and its landing page accents.
const AREA = {
  core: ['#E9C46A', '#3D2E05', 'pulse'], vault: ['#7A4FCF', '#fff', 'file'], treasury: ['#1E6B37', '#fff', 'bank'],
  operations: ['#C2571A', '#fff', 'pulse'], talent: ['#2F6FEB', '#fff', 'users'], admin: ['#14213D', '#fff', 'cog'],
  cadence: ['#0E7C86', '#fff', 'briefcase'], tidemark: ['#1B6E8F', '#fff', 'shield'], hex: ['#14B67F', '#06140F', 'database'],
  access: ['#A1361B', '#fff', 'key'], caravan: ['#8A5A00', '#fff', 'truck'], covenant: ['#7A1F57', '#fff', 'pen'],
  relay: ['#C8405E', '#fff', 'ticket'], meridian: ['#16205B', '#fff', 'target'], voyage: ['#0F766E', '#fff', 'plane'],
  bulwark: ['#4B5563', '#fff', 'shield'], almanac: ['#854D0E', '#fff', 'book'], forge: ['#B45309', '#fff', 'wrench'],
};
const SPARE = ['#3D63DD', '#1E6B37', '#A1361B', '#6B3FA0', '#0E6E80', '#8A5A00'];
export function areaLook(a) {
  if (AREA[a.id]) return { bg: AREA[a.id][0], ink: AREA[a.id][1], icon: AREA[a.id][2] };
  const n = [...String(a.id)].reduce((s, c) => s + c.charCodeAt(0), 0);
  return { bg: SPARE[n % SPARE.length], ink: '#fff', icon: iconFor(a.name, a.id) };
}
