import { BullRegistrar } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';

import { useQueueProcessor } from '@common/utils/startup-app';

import { GetEnabledNodesQuery } from '@modules/nodes/queries/get-enabled-nodes';

@Injectable()
export class BullWorkersBootstrap implements OnApplicationBootstrap {
    private readonly logger = new Logger(BullWorkersBootstrap.name);
    private readonly ready: Promise<void>;
    private resolveReady: () => void = () => undefined;
    private rejectReady: (error: unknown) => void = () => undefined;

    constructor(
        private readonly bullRegistrar: BullRegistrar,
        private readonly queryBus: QueryBus,
    ) {
        this.ready = new Promise<void>((resolve, reject) => {
            this.resolveReady = resolve;
            this.rejectReady = reject;
        });

        if (!useQueueProcessor()) {
            this.resolveReady();
        }
    }

    public whenReady(): Promise<void> {
        return this.ready;
    }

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
        try {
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
            this.resolveReady();
        } catch (error) {
            this.rejectReady(error);
            throw error;
        }
    }
}
