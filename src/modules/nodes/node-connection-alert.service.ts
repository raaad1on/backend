import { Injectable } from '@nestjs/common';

import {
    ConnectionAlertState,
    connectionRestoreKind,
    noteConnectionLoss,
    shouldAnnounceConnectionLost,
} from '@common/helpers/node-alerts';
import { RawCacheService } from '@common/raw-cache';

const CONNECTION_ALERT_TTL_SECONDS = 7 * 24 * 60 * 60;

@Injectable()
export class NodeConnectionAlertService {
    constructor(private readonly rawCacheService: RawCacheService) {}

    public async noteDisconnect(nodeUuid: string, now: number = Date.now()): Promise<void> {
        const key = this.key(nodeUuid);
        const current = await this.rawCacheService.get<ConnectionAlertState>(key);
        const next = noteConnectionLoss(current, now);
        await this.rawCacheService.set(key, next, CONNECTION_ALERT_TTL_SECONDS);
    }

    public async shouldAnnounceLost(nodeUuid: string, now: number = Date.now()): Promise<boolean> {
        const key = this.key(nodeUuid);
        const current = await this.rawCacheService.get<ConnectionAlertState>(key);
        if (!current) {
            return false;
        }

        await this.rawCacheService.set(key, current, CONNECTION_ALERT_TTL_SECONDS);

        if (!shouldAnnounceConnectionLost(current, now)) {
            return false;
        }

        await this.rawCacheService.set(
            key,
            { ...current, announced: true },
            CONNECTION_ALERT_TTL_SECONDS,
        );
        return true;
    }

    public async consumeRestore(nodeUuid: string): Promise<boolean> {
        const current = await this.rawCacheService.getDel<ConnectionAlertState>(this.key(nodeUuid));
        return connectionRestoreKind(current) === 'restored';
    }

    private key(nodeUuid: string): string {
        return `node_connection_alert:${nodeUuid}`;
    }
}
