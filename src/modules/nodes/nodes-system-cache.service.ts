import { CACHE_KEYS } from '@contract/constants';

import { Injectable } from '@nestjs/common';

import { RawCacheService } from '@common/raw-cache';

import { INodeHotCache, INodeSystem, INodeVersions } from './interfaces';

const EMPTY_NODE_SYSTEM_INFO: INodeSystem['info'] = {
    arch: '',
    cpus: 1,
    cpuModel: '',
    memoryTotal: 0,
    hostname: '',
    platform: '',
    release: '',
    type: '',
    version: '',
    networkInterfaces: [],
};

type TNodeCacheSource = {
    uuid: string;
};

function parseInfo(raw: unknown): INodeSystem['info'] | null {
    if (!raw || typeof raw !== 'object') {
        return null;
    }

    const info = raw as Partial<INodeSystem['info']>;
    if (typeof info.memoryTotal !== 'number' || typeof info.cpus !== 'number') {
        return null;
    }

    return info as INodeSystem['info'];
}

function parseVersions(raw: unknown): INodeVersions | null {
    if (!raw || typeof raw !== 'object') {
        return null;
    }

    const versions = raw as Partial<INodeVersions>;
    if (typeof versions.xray !== 'string' || typeof versions.node !== 'string') {
        return null;
    }

    return { xray: versions.xray, node: versions.node };
}

function parseJson<T>(raw: unknown): T | null {
    if (typeof raw !== 'string' || raw.length === 0) {
        return null;
    }

    try {
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}

@Injectable()
export class NodesSystemCacheService {
    constructor(private readonly rawCacheService: RawCacheService) {}

    async getMany(nodes: TNodeCacheSource[]): Promise<Map<string, INodeHotCache>> {
        const pipe = this.rawCacheService.createPipeline();
        for (const node of nodes) {
            pipe.get(CACHE_KEYS.NODE_SYSTEM_INFO(node.uuid));
            pipe.get(CACHE_KEYS.NODE_SYSTEM_STATS(node.uuid));
            pipe.get(CACHE_KEYS.NODE_USERS_ONLINE(node.uuid));
            pipe.get(CACHE_KEYS.NODE_VERSIONS(node.uuid));
            pipe.get(CACHE_KEYS.NODE_XRAY_UPTIME(node.uuid));
        }

        const results = await pipe.exec();
        const map = new Map<string, INodeHotCache>();

        const KEYS_PER_NODE = 5;

        if (!results) {
            for (const node of nodes) {
                map.set(node.uuid, {
                    system: null,
                    versions: null,
                    xrayUptime: 0,
                    onlineUsers: null,
                });
            }
            return map;
        }

        for (let i = 0; i < nodes.length; i++) {
            const base = i * KEYS_PER_NODE;
            const [infoErr, rawInfo] = results[base];
            const [statsErr, rawStats] = results[base + 1];
            const [onlineErr, rawOnline] = results[base + 2];
            const [versionsErr, rawVersions] = results[base + 3];
            const [uptimeErr, rawUptime] = results[base + 4];

            const stats = !statsErr ? parseJson<INodeSystem['stats']>(rawStats) : null;
            const info = !infoErr ? parseInfo(parseJson(rawInfo)) : null;
            const system = stats
                ? {
                      info: info ?? EMPTY_NODE_SYSTEM_INFO,
                      stats,
                  }
                : null;

            const versions = !versionsErr ? parseVersions(parseJson(rawVersions)) : null;
            const xrayUptime = !uptimeErr && rawUptime ? Number(rawUptime) : 0;
            const onlineUsers =
                !onlineErr && rawOnline !== null && rawOnline !== undefined
                    ? Number(rawOnline)
                    : null;

            map.set(nodes[i].uuid, { system, versions, xrayUptime, onlineUsers });
        }

        return map;
    }

    async getOne(uuid: string): Promise<INodeHotCache> {
        const [info, stats, versions, xrayUptime, rawOnline] = await Promise.all([
            this.rawCacheService.get<INodeSystem['info']>(CACHE_KEYS.NODE_SYSTEM_INFO(uuid)),
            this.rawCacheService.get<INodeSystem['stats']>(CACHE_KEYS.NODE_SYSTEM_STATS(uuid)),
            this.rawCacheService.get<INodeVersions>(CACHE_KEYS.NODE_VERSIONS(uuid)),
            this.rawCacheService.getNumber(CACHE_KEYS.NODE_XRAY_UPTIME(uuid)),
            this.rawCacheService.get<number | string>(CACHE_KEYS.NODE_USERS_ONLINE(uuid)),
        ]);

        const resolvedInfo = parseInfo(info);
        const system = stats
            ? {
                  info: resolvedInfo ?? EMPTY_NODE_SYSTEM_INFO,
                  stats,
              }
            : null;

        return {
            system,
            versions: parseVersions(versions),
            xrayUptime,
            onlineUsers: rawOnline === null || rawOnline === undefined ? null : Number(rawOnline),
        };
    }

    async delete(uuid: string): Promise<void> {
        await this.rawCacheService.delMany([
            CACHE_KEYS.NODE_SYSTEM_INFO(uuid),
            CACHE_KEYS.NODE_SYSTEM_STATS(uuid),
            CACHE_KEYS.NODE_USERS_ONLINE(uuid),
            CACHE_KEYS.NODE_VERSIONS(uuid),
            CACHE_KEYS.NODE_XRAY_UPTIME(uuid),
        ]);
    }

    async getTotalOnlineUsers(nodes: { uuid: string }[]): Promise<number> {
        const pipe = this.rawCacheService.createPipeline();
        for (const node of nodes) {
            pipe.get(CACHE_KEYS.NODE_USERS_ONLINE(node.uuid));
        }

        const results = await pipe.exec();
        if (!results) return 0;

        return results.reduce((sum, [err, raw]) => sum + (!err && raw ? Number(raw) : 0), 0);
    }
}
