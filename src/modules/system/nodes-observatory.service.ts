import pMap from 'p-map';

import { Injectable, Logger } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';

import { AxiosService } from '@common/axios';
import {
    INodeObservatoryHealthPing,
    INodeObservatoryOutbound,
    TGetObservatoryResult,
    TNodeObservatoryErrorKind,
} from '@common/axios/node-observatory.contract';
import { RawCacheService } from '@common/raw-cache';
import { fail, ok, TResult } from '@common/types';
import { CACHE_KEYS, CACHE_KEYS_TTL, ERRORS } from '@libs/contracts/constants';

import { NodesEntity } from '@modules/nodes/entities/nodes.entity';
import { GetAllNodesQuery } from '@modules/nodes/queries/get-all-nodes';

const POLL_CONCURRENCY = 20;

export interface INodesObservatoryNode {
    nodeUuid: string;
    nodeName: string;
    isConnected: boolean;
    isDisabled: boolean;
    ok: boolean;
    error: string | null;
    collectedAt: string | null;
    outbounds: INodeObservatoryOutbound[];
}

interface ICachedObservatorySnapshot {
    ok: boolean;
    error: string | null;
    collectedAt: string | null;
    outbounds: INodeObservatoryOutbound[];
}

@Injectable()
export class NodesObservatoryService {
    private readonly logger = new Logger(NodesObservatoryService.name);
    private readonly inflight = new Map<string, Promise<ICachedObservatorySnapshot>>();

    constructor(
        private readonly queryBus: QueryBus,
        private readonly axiosService: AxiosService,
        private readonly rawCacheService: RawCacheService,
    ) {}

    public async getNodesObservatory(): Promise<TResult<{ nodes: INodesObservatoryNode[] }>> {
        try {
            const nodesResult = await this.queryBus.execute(new GetAllNodesQuery());

            if (!nodesResult.isOk) {
                return fail(ERRORS.INTERNAL_SERVER_ERROR);
            }

            const nodes = await pMap(nodesResult.response, (node) => this.collectNode(node), {
                concurrency: POLL_CONCURRENCY,
            });

            return ok({ nodes });
        } catch (error) {
            this.logger.error(error);
            return fail(ERRORS.INTERNAL_SERVER_ERROR);
        }
    }

    private async collectNode(node: NodesEntity): Promise<INodesObservatoryNode> {
        const base = {
            nodeUuid: node.uuid,
            nodeName: node.name,
            isConnected: node.isConnected,
            isDisabled: node.isDisabled,
        };

        if (node.isDisabled) {
            return {
                ...base,
                ok: false,
                error: 'node disabled',
                collectedAt: null,
                outbounds: [],
            };
        }

        if (!node.isConnected) {
            return {
                ...base,
                ok: false,
                error: 'node disconnected',
                collectedAt: null,
                outbounds: [],
            };
        }

        const snapshot = await this.getCachedSnapshot(node);

        return {
            ...base,
            ...snapshot,
        };
    }

    private async getCachedSnapshot(node: NodesEntity): Promise<ICachedObservatorySnapshot> {
        const cacheKey = CACHE_KEYS.NODE_OBSERVATORY(node.uuid);
        const cached = await this.rawCacheService.get<ICachedObservatorySnapshot>(cacheKey);

        if (cached) {
            return cached;
        }

        const pending = this.inflight.get(node.uuid);
        if (pending) {
            return pending;
        }

        const request = this.pollNode(node)
            .then(async (snapshot) => {
                await this.rawCacheService.set(cacheKey, snapshot, CACHE_KEYS_TTL.NODE_OBSERVATORY);
                return snapshot;
            })
            .finally(() => {
                this.inflight.delete(node.uuid);
            });

        this.inflight.set(node.uuid, request);
        return request;
    }

    private async pollNode(node: NodesEntity): Promise<ICachedObservatorySnapshot> {
        const result = await this.axiosService.getObservatory({
            address: node.address,
            port: node.port,
            proxyUrl: node.proxyUrl,
        });

        if (!result.ok) {
            return {
                ok: false,
                error: this.errorMessage(result),
                collectedAt: null,
                outbounds: [],
            };
        }

        return {
            ok: true,
            error: null,
            collectedAt: result.collectedAt,
            outbounds: this.sanitizeOutbounds(result.outbounds),
        };
    }

    private errorMessage(result: Extract<TGetObservatoryResult, { ok: false }>): string {
        const labels: Record<TNodeObservatoryErrorKind, string> = {
            'missing-endpoint': 'observatory endpoint missing',
            timeout: 'node timeout',
            unreachable: 'node unreachable',
            'node-error': result.message || 'node error',
        };

        return labels[result.kind];
    }

    private sanitizeOutbounds(outbounds: unknown[]): INodeObservatoryOutbound[] {
        const sanitized: INodeObservatoryOutbound[] = [];

        for (const item of outbounds) {
            const outbound = this.sanitizeOutbound(item);
            if (outbound) {
                sanitized.push(outbound);
            }
        }

        return sanitized;
    }

    private sanitizeOutbound(item: unknown): INodeObservatoryOutbound | null {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return null;
        }

        const record = item as Record<string, unknown>;
        if (typeof record.tag !== 'string' || record.tag.length === 0) {
            return null;
        }

        return {
            tag: record.tag,
            alive: Boolean(record.alive),
            delayMs: this.asNumber(record.delayMs),
            lastSeenTime: this.asNumber(record.lastSeenTime),
            lastTryTime: this.asNumber(record.lastTryTime),
            healthPing: this.sanitizeHealthPing(record.healthPing),
        };
    }

    private sanitizeHealthPing(value: unknown): INodeObservatoryHealthPing | null {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return null;
        }

        const ping = value as Record<string, unknown>;
        return {
            all: this.asNumber(ping.all),
            fail: this.asNumber(ping.fail),
            averageNs: this.asNumber(ping.averageNs),
            deviationNs: this.asNumber(ping.deviationNs),
            minNs: this.asNumber(ping.minNs),
            maxNs: this.asNumber(ping.maxNs),
        };
    }

    private asNumber(value: unknown): number {
        return typeof value === 'number' && Number.isFinite(value) ? value : 0;
    }
}
