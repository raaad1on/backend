import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { NodeSystemSchema } from '@libs/contracts/models';

export const GetNodesDashboardSnapshotResponseSchema = z.object({
    response: z.array(
        z.object({
            uuid: z.uuid(),
            isConnected: z.boolean(),
            isConnecting: z.boolean(),
            isDisabled: z.boolean(),
            lastStatusChange: z.nullable(z.iso.datetime().transform((str) => new Date(str))),
            lastStatusMessage: z.nullable(z.string()),
            trafficUsedBytes: z.nullable(z.number()),
            channelLimitBitsPerSec: z.nullable(z.number()),
            tags: z.array(z.string()),
            system: z.nullable(NodeSystemSchema),
            versions: z.nullable(
                z.object({
                    xray: z.string(),
                    node: z.string(),
                }),
            ),
            xrayUptime: z.number(),
            usersOnline: z.nullable(z.number()),
        }),
    ),
});

export class GetNodesDashboardSnapshotResponseDto extends createZodDto(
    GetNodesDashboardSnapshotResponseSchema,
) {}
