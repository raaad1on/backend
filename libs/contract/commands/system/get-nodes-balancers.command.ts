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

const NODES_BALANCER_MEMBER_STATUS = ['IN', 'RANK', 'RTT', 'FAIL', 'DEAD', 'NODATA'] as const;

export namespace GetNodesBalancersCommand {
    export const url = REST_API.SYSTEM.STATS.NODES_BALANCERS;
    export const TSQ_url = url;

    export const endpointDetails = getEndpointDetails(
        SYSTEM_ROUTES.STATS.NODES_BALANCERS,
        'get',
        'Get Nodes Balancers',
        { scope: 'nodes-balancers', kind: 'read' },
    );

    export const ResponseSchema = z.object({
        response: z.object({
            nodes: z.array(
                z.object({
                    nodeUuid: z.string(),
                    nodeName: z.string(),
                    profileName: z.nullable(z.string()),
                    ok: z.boolean(),
                    error: z.nullable(z.string()),
                    collectedAt: z.nullable(z.iso.datetime()),
                    balancers: z.array(
                        z.object({
                            tag: z.string(),
                            selector: z.array(z.string()),
                            fallbackTag: z.nullable(z.string()),
                            strategy: z.string(),
                            expected: z.number(),
                            maxRtt: z.nullable(z.string()),
                            maxRttMs: z.nullable(z.number()),
                            baselines: z.array(z.string()),
                            tolerance: z.number(),
                            empty: z.boolean(),
                            selected: z.array(z.string()),
                            members: z.array(
                                z.object({
                                    tag: z.string(),
                                    status: z.enum(NODES_BALANCER_MEMBER_STATUS),
                                    alive: z.nullable(z.boolean()),
                                    delayMs: z.nullable(z.number()),
                                    cost: z.number(),
                                    score: z.nullable(z.number()),
                                    healthPing: z.nullable(HealthPingSchema),
                                }),
                            ),
                        }),
                    ),
                }),
            ),
        }),
    });

    export type Response = z.infer<typeof ResponseSchema>;
}
