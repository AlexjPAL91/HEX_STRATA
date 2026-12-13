import { Notifications } from './core/Work.jsx';
import { Microsoft } from './admin/Microsoft.jsx';
import { Preferences } from './core/Settings.jsx';
import { Control, Users, Groups, Activity, Modules, Provisioning } from './admin/People.jsx';
import { Reports, ReportBuilder, Scheduler, ReportRuns } from './admin/Reporting.jsx';
import { Import, ImportFormats } from './admin/Import.jsx';
import ModuleHome from './ModuleHome.jsx';
import { Automations } from './admin/Automations.jsx';
import { Workflows } from './admin/Workflows.jsx';
import { Forms } from './Forms.jsx';
import { StrataMap, StrataHealth, StrataChecks, StrataJobs } from './strata/Strata.jsx';
import { StrataDatabases } from './strata/Databases.jsx';
import { MonitorMaintenance } from './hex/Maintenance.jsx';
import { StrataQuality, StrataAccess, StrataActivity } from './strata/Governance.jsx';
import { StrataBedrock } from './strata/Bedrock.jsx';
import { StrataLook } from './strata/Look.jsx';
import { MonitorHome, MonitorDatabase, MonitorIncidents, MonitorRules, MonitorTargets } from './hex/Monitor.jsx';
import { MonitorProblems } from './hex/Problems.jsx';
import { MonitorTopology } from './hex/Topology.jsx';
import { MonitorAgents } from './hex/Agents.jsx';
import { MonitorDashboards } from './hex/Dashboards.jsx';
import { MonitorTuning } from './hex/Tuning.jsx';
import { MonitorDrift, MonitorSecurity } from './hex/Govern.jsx';
import { MonitorFixes, MonitorRunbooks, MonitorRouting, MonitorChatApps } from './hex/Automate.jsx';
import { ConfigAlerts, ConfigDigest, ConfigDexChat } from './hex/Configure.jsx';

// Page components named in module manifests ("component": "StrataMap")
export const PAGES = { Notifications, Microsoft, Preferences, Control, Users, Groups, Activity, Modules, Provisioning, Reports, ReportBuilder, Scheduler, ReportRuns, Import, ImportFormats, ModuleHome, Automations, Workflows, Forms, StrataMap, StrataBedrock, StrataDatabases, MonitorMaintenance, StrataQuality, StrataAccess, StrataActivity, StrataHealth, StrataChecks, StrataJobs, StrataLook, MonitorHome, MonitorDatabase, MonitorIncidents, MonitorRules, MonitorTargets, MonitorProblems, MonitorTopology, MonitorAgents, MonitorDashboards, MonitorTuning, MonitorDrift, MonitorSecurity, MonitorFixes, MonitorRunbooks, MonitorRouting, MonitorChatApps, ConfigAlerts, ConfigDigest, ConfigDexChat };
