import { TNodeEvents } from '@libs/contracts/constants';

import { NodesEntity } from '@modules/nodes/entities/nodes.entity';

export type NodeEventMeta = Record<string, string | number | null>;

export class NodeEvent {
    node: NodesEntity;
    eventName: TNodeEvents;
    meta?: NodeEventMeta;

    constructor(node: NodesEntity, event: TNodeEvents, meta?: NodeEventMeta) {
        this.node = node;
        this.eventName = event;
        this.meta = meta;
    }
}
