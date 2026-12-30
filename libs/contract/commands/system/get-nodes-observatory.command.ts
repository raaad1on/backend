import { z } from 'zod';

import { REST_API, SYSTEM_ROUTES } from '../../api';
import { getEndpointDetails } from '../../constants';

const HealthPingSchema = z.object({
    all: z.number(),
    fail: z.number(),
    averageNs: z.number(),
    deviationNs: z.number(),
    minNs: z.number(),
    maxNs: z.number(),
});

export namespace GetNodesObservatoryCommand {
    export const url = REST_API.SYSTEM.STATS.NODES_OBSERVATORY;
    export const TSQ_url = url;

    export const endpointDetails = getEndpointDetails(
        SYSTEM_ROUTES.STATS.NODES_OBSERVATORY,
        'get',
        'Get Nodes Observatory',
        { scope: 'nodes-observatory', kind: 'read' },
    );

    export const ResponseSchema = z.object({
        response: z.object({
            nodes: z.array(
                z.object({
                    nodeUuid: z.string(),
                    nodeName: z.string(),
                    isConnected: z.boolean(),
                    isDisabled: z.boolean(),
                    ok: z.boolean(),
                    error: z.nullable(z.string()),
                    collectedAt: z.nullable(z.iso.datetime()),
                    outbounds: z.array(
                        z.object({
                            tag: z.string(),
                            alive: z.boolean(),
                            delayMs: z.number(),
                            lastSeenTime: z.number(),
                            lastTryTime: z.number(),
                            healthPing: z.nullable(HealthPingSchema),
                        }),
                    ),
                }),
            ),
        }),
    });

    export type Response = z.infer<typeof ResponseSchema>;
}
