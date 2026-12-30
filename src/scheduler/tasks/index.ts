import { InfraBillingNodesNotificationsTask } from './crm/infra-billing-nodes-notifications/infra-billing-nodes-notifications.task';
import { ExportMetricsTask } from './export-metrics/export-metrics.task';
import { SyncMetricsTask } from './export-metrics/sync-metrics.task';
import { ResetNodeTrafficTask } from './reset-node-traffic/reset-node-traffic.service';
import { ReviewNodeAlertsTask } from './review-node-alerts/review-node-alerts.task';
import { ReviewNodesTask } from './review-nodes/review-nodes.task';

export const JOBS_SERVICES = [
    ResetNodeTrafficTask,
    ReviewNodesTask,
    ReviewNodeAlertsTask,
    ExportMetricsTask,
    SyncMetricsTask,
    InfraBillingNodesNotificationsTask,
];
