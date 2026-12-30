import { Injectable, Logger } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { Cron } from '@nestjs/schedule';

import { UpdateNodeCommand } from '@modules/nodes/commands/update-node';
import { FindNodesByCriteriaQuery } from '@modules/nodes/queries/find-nodes-by-criteria';
import { GetEnabledNodesPartialQuery } from '@modules/nodes/queries/get-enabled-nodes-partial/get-enabled-nodes-partial.query';

import { NodesQueuesService } from '@queue/_nodes';

import { JOBS_INTERVALS } from '../../intervals';

const STALE_CONNECTING_MS = 180_000;

@Injectable()
export class NodeHealthCheckTask {
    private static readonly CRON_NAME = 'nodeHealthCheck';
    private readonly logger = new Logger(NodeHealthCheckTask.name);
    private cronName: string;

    private isNodesRestarted: boolean;
    constructor(
        private readonly queryBus: QueryBus,
        private readonly commandBus: CommandBus,
        private readonly nodesQueuesService: NodesQueuesService,
    ) {
        this.cronName = NodeHealthCheckTask.CRON_NAME;
        this.isNodesRestarted = false;
    }

    @Cron(JOBS_INTERVALS.NODE_HEALTH_CHECK, {
        name: NodeHealthCheckTask.CRON_NAME,
        waitForCompletion: true,
    })
    async handleCron() {
        try {
            if (!this.isNodesRestarted) {
                this.logger.log('Restarting all nodes on application start.');

                await this.nodesQueuesService.startAllNodes({
                    emitter: this.cronName,
                });

                this.isNodesRestarted = true;

                return;
            }

            await this.releaseStaleConnectingNodes();

            const nodesResponse = await this.queryBus.execute(new GetEnabledNodesPartialQuery());
            if (!nodesResponse.isOk) {
                return;
            }

            if (nodesResponse.response.length === 0) {
                return;
            }

            await this.nodesQueuesService.checkNodeHealthBulk(nodesResponse.response);

            return;
        } catch (error) {
            this.logger.error(`Error in NodeHealthCheckService: ${error}`);
        }
    }

    private async releaseStaleConnectingNodes() {
        const staleBefore = new Date(Date.now() - STALE_CONNECTING_MS);
        const staleNodes = await this.queryBus.execute(
            new FindNodesByCriteriaQuery({
                isDisabled: false,
                isConnecting: true,
                updatedAt: {
                    lt: staleBefore,
                },
            }),
        );

        if (!staleNodes.isOk || staleNodes.response.length === 0) {
            return;
        }

        for (const node of staleNodes.response) {
            try {
                if (await this.nodesQueuesService.isNodeStartInFlight(node.uuid)) {
                    continue;
                }

                this.logger.warn(
                    `Node ${node.uuid} stayed connecting since ${node.updatedAt.toISOString()}, releasing start lock`,
                );

                const updateNodeResult = await this.commandBus.execute(
                    new UpdateNodeCommand({
                        uuid: node.uuid,
                        isConnecting: false,
                        isConnected: false,
                    }),
                );

                if (!updateNodeResult.isOk) {
                    this.logger.error(`Failed to release stale start lock for node ${node.uuid}`);
                    continue;
                }

                await this.nodesQueuesService.startNode({
                    nodeUuid: node.uuid,
                    force: true,
                });
            } catch (error) {
                this.logger.error(
                    `Failed to recover stale connecting node ${node.uuid}: ${error}`,
                );
            }
        }
    }
}
