import { Injectable, Logger } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';

import {
    HoldAlertState,
    NODE_ALERT,
    advanceHoldAlert,
    channelUtilizationPercent,
    degradedBalancers,
    loadAveragePercent,
} from '@common/helpers/node-alerts';
import { RawCacheService } from '@common/raw-cache';
import { prettyBytesUtil } from '@common/utils/bytes/pretty-bytes.util';
import { EVENTS, TNodeEvents } from '@libs/contracts/constants';
import { TNodeSystemInfo, TNodeSystemStats } from '@libs/contracts/models';

import { NodeEvent, NodeEventMeta } from '@integration-modules/notifications/interfaces';

import { NodesEntity } from '@modules/nodes/entities/nodes.entity';
import { NodesSystemCacheService } from '@modules/nodes/nodes-system-cache.service';
import { GetEnabledNodesQuery } from '@modules/nodes/queries/get-enabled-nodes/get-enabled-nodes.query';
import { NodesBalancersService } from '@modules/system/nodes-balancers.service';

import { JOBS_INTERVALS } from '../../intervals';

const METRIC_ALERT_TTL_SECONDS = 2 * 24 * 60 * 60;

type MetricKind = 'channel' | 'load' | 'balancer';

@Injectable()
export class ReviewNodeAlertsTask {
    private static readonly CRON_NAME = 'reviewNodeAlerts';
    private readonly logger = new Logger(ReviewNodeAlertsTask.name);

    constructor(
        private readonly queryBus: QueryBus,
        private readonly eventEmitter: EventEmitter2,
        private readonly rawCacheService: RawCacheService,
        private readonly nodesSystemCacheService: NodesSystemCacheService,
        private readonly nodesBalancersService: NodesBalancersService,
    ) {}

    @Cron(JOBS_INTERVALS.REVIEW_NODE_ALERTS, {
        name: ReviewNodeAlertsTask.CRON_NAME,
        waitForCompletion: true,
    })
    async handleCron() {
        try {
            const nodesResponse = await this.queryBus.execute(new GetEnabledNodesQuery());
            if (!nodesResponse.isOk || nodesResponse.response.length === 0) {
                return;
            }

            const nodes = nodesResponse.response;
            const cache = await this.nodesSystemCacheService.getMany(nodes);
            const balancersResult = await this.nodesBalancersService.getNodesBalancers();
            const balancersByNode = new Map(
                balancersResult.isOk
                    ? balancersResult.response.nodes.map((node) => [node.nodeUuid, node])
                    : [],
            );
            const now = Date.now();

            for (const node of nodes) {
                if (!node.isConnected) {
                    continue;
                }

                const hot = cache.get(node.uuid);
                await this.reviewChannel(node, hot?.system?.stats ?? null, now);
                await this.reviewLoad(
                    node,
                    hot?.system?.stats ?? null,
                    hot?.system?.info && hot.system.info.memoryTotal > 0 ? hot.system.info : null,
                    now,
                );

                if (!balancersResult.isOk) {
                    continue;
                }

                const snapshot = balancersByNode.get(node.uuid);
                if (!snapshot?.ok) {
                    continue;
                }

                await this.reviewBalancers(node, snapshot.balancers, now);
            }
        } catch (error) {
            this.logger.error(`Error in ReviewNodeAlertsTask: ${error}`);
        }
    }

    private async reviewChannel(
        node: NodesEntity,
        stats: TNodeSystemStats | null,
        now: number,
    ): Promise<void> {
        const iface = stats?.interface;
        if (!iface) {
            return;
        }

        const limitBits =
            node.channelLimitBitsPerSec === null ? null : Number(node.channelLimitBitsPerSec);
        const percent = channelUtilizationPercent(
            iface.rxBytesPerSec,
            iface.txBytesPerSec,
            limitBits,
        );
        const ceilingBytesPerSec =
            (limitBits && limitBits > 0 ? limitBits : NODE_ALERT.DEFAULT_CHANNEL_LIMIT_BITS) / 8;
        const usedBytesPerSec = Math.max(iface.rxBytesPerSec, iface.txBytesPerSec);

        await this.applyHold(node, 'channel', percent > NODE_ALERT.CHANNEL_PERCENT, now, {
            holdMs: NODE_ALERT.CHANNEL_HOLD_MS,
            highEvent: EVENTS.NODE.CHANNEL_HIGH,
            normalEvent: EVENTS.NODE.CHANNEL_NORMAL,
            meta: {
                percent,
                used: prettyBytesUtil(usedBytesPerSec, true),
                ceiling: prettyBytesUtil(ceilingBytesPerSec, true),
                durationMin: NODE_ALERT.CHANNEL_HOLD_MS / 60_000,
            },
        });
    }

    private async reviewLoad(
        node: NodesEntity,
        stats: TNodeSystemStats | null,
        info: TNodeSystemInfo | null,
        now: number,
    ): Promise<void> {
        const loadAvg = stats?.loadAvg?.[0];
        if (loadAvg === undefined || !info) {
            return;
        }

        const cpus = Math.max(info.cpus, 1);
        const percent = loadAveragePercent(loadAvg, cpus);

        await this.applyHold(node, 'load', percent > NODE_ALERT.LOAD_PERCENT, now, {
            holdMs: NODE_ALERT.LOAD_HOLD_MS,
            highEvent: EVENTS.NODE.LOAD_HIGH,
            normalEvent: EVENTS.NODE.LOAD_NORMAL,
            meta: {
                percent,
                loadAvg: Number(loadAvg.toFixed(2)),
                cpus,
                durationMin: NODE_ALERT.LOAD_HOLD_MS / 60_000,
            },
        });
    }

    private async reviewBalancers(
        node: NodesEntity,
        balancers: { tag: string; members: { alive: boolean | null }[] }[],
        now: number,
    ): Promise<void> {
        const degraded = degradedBalancers(balancers);
        const summary = degraded
            .map((balancer) => `${balancer.tag} ${balancer.alive}/${balancer.total}`)
            .join(', ');

        await this.applyHold(node, 'balancer', degraded.length > 0, now, {
            holdMs: NODE_ALERT.BALANCER_HOLD_MS,
            highEvent: EVENTS.NODE.BALANCER_DEGRADED,
            normalEvent: EVENTS.NODE.BALANCER_RECOVERED,
            meta: {
                balancers: summary || null,
                durationMin: NODE_ALERT.BALANCER_HOLD_MS / 60_000,
            },
        });
    }

    private async applyHold(
        node: NodesEntity,
        kind: MetricKind,
        active: boolean,
        now: number,
        options: {
            holdMs: number;
            highEvent: TNodeEvents;
            normalEvent: TNodeEvents;
            meta: NodeEventMeta;
        },
    ): Promise<void> {
        const key = this.key(node.uuid, kind);
        const current = await this.rawCacheService.get<HoldAlertState>(key);
        const next = advanceHoldAlert(current, active, now, options.holdMs);

        if (next.state) {
            await this.rawCacheService.set(key, next.state, METRIC_ALERT_TTL_SECONDS);
        } else {
            await this.rawCacheService.del(key);
        }

        if (next.announce) {
            this.eventEmitter.emit(
                options.highEvent,
                new NodeEvent(node, options.highEvent, options.meta),
            );
        }

        if (next.recover) {
            this.eventEmitter.emit(
                options.normalEvent,
                new NodeEvent(node, options.normalEvent, options.meta),
            );
        }
    }

    private key(nodeUuid: string, kind: MetricKind): string {
        return `node_metric_alert:${nodeUuid}:${kind}`;
    }
}
