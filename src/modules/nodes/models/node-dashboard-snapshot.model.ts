import { NodesEntity } from '../entities';
import { INodeHotCache, INodeSystem, INodeVersions } from '../interfaces';

export class NodeDashboardSnapshotModel {
    public uuid: string;
    public isConnected: boolean;
    public isConnecting: boolean;
    public isDisabled: boolean;
    public lastStatusChange: Date | null;
    public lastStatusMessage: null | string;
    public trafficUsedBytes: null | number;
    public channelLimitBitsPerSec: null | number;
    public tags: string[];
    public xrayUptime: number;
    public usersOnline: number | null;
    public system: INodeSystem | null;
    public versions: INodeVersions | null;

    constructor(data: NodesEntity, hotCache: INodeHotCache) {
        this.uuid = data.uuid;
        this.isConnected = data.isConnected;
        this.isConnecting = data.isConnecting;
        this.isDisabled = data.isDisabled;
        this.lastStatusChange = data.lastStatusChange;
        this.lastStatusMessage = data.lastStatusMessage;
        this.trafficUsedBytes =
            data.trafficUsedBytes === null || data.trafficUsedBytes === undefined
                ? null
                : Number(data.trafficUsedBytes);
        this.channelLimitBitsPerSec =
            data.channelLimitBitsPerSec === null || data.channelLimitBitsPerSec === undefined
                ? null
                : Number(data.channelLimitBitsPerSec);
        this.tags = data.tags;
        this.system = hotCache.system;
        this.usersOnline = hotCache.onlineUsers;
        this.versions = hotCache.versions;
        this.xrayUptime = hotCache.xrayUptime;
    }
}
