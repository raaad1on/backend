import { BullRegistrar } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';

import { useQueueProcessor } from '@common/utils/startup-app';

import { GetEnabledNodesQuery } from '@modules/nodes/queries/get-enabled-nodes';

@Injectable()
export class BullWorkersBootstrap implements OnApplicationBootstrap {
    private readonly logger = new Logger(BullWorkersBootstrap.name);

    constructor(
        private readonly bullRegistrar: BullRegistrar,
        private readonly queryBus: QueryBus,
    ) {}

    onApplicationBootstrap(): void {
        if (!useQueueProcessor()) {
            return;
        }

        // Nest awaits bootstrap hooks in sequence. Waiting here would block
        // CqrsModule.onApplicationBootstrap if this module runs first.
        setImmediate(() => {
            void this.registerWhenQueriesReady();
        });
    }

    private async registerWhenQueriesReady(): Promise<void> {
        const deadline = Date.now() + 15_000;

        while (Date.now() < deadline) {
            try {
                await this.queryBus.execute(new GetEnabledNodesQuery());
                break;
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (!message.includes('No handler found')) {
                    break;
                }

                await new Promise((resolve) => setTimeout(resolve, 50));
            }
        }

        this.bullRegistrar.register();
        this.logger.log('Bull workers started after application bootstrap.');
    }
}
