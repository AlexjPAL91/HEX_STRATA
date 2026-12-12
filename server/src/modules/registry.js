// Strata on its own: the Strata area, Admin, and a hidden Core that holds the shared plumbing
// (notifications, approvals for workflows, preferences). Each folder under src/modules/<id> has a manifest (index.js),
// optional migrations/*.sql, routes, datasets (pages and reports), import targets and seed data.
import coreFull from './core/index.js';
import admin from './admin/index.js';
import generated from './generated/index.js';
import { extendStrata } from './strata/index.js';

const strata = extendStrata(generated.find((m) => m.id === 'paldb'));
// Core stays for its tables and routes, but has no pages, reports or menu of its own here
const core = { ...coreFull, hidden: true, nav: [], pages: {}, datasets: {}, importTargets: {}, boards: undefined };

export const MODULES = [core, strata, admin].sort((a, b) => a.order - b.order);
export const moduleById = (id) => MODULES.find((m) => m.id === id) || null;

/** Every dataset across modules: these back the table pages and are the report library. */
export function allDatasets() {
  const out = [];
  for (const m of MODULES) for (const [id, ds] of Object.entries(m.datasets || {})) out.push({ ...ds, id, area: m.id });
  return out;
}
export const datasetById = (id) => allDatasets().find((d) => d.id === id) || null;

/** Every place an import can go. */
export function allImportTargets() {
  const out = [];
  for (const m of MODULES) for (const [id, t] of Object.entries(m.importTargets || {})) out.push({ ...t, id, area: m.id });
  return out;
}
export const importTargetById = (id) => allImportTargets().find((t) => t.id === id) || null;
