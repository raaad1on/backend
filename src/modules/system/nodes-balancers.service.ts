import pMap from 'p-map';

import { Injectable, Logger } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';

import {
    BalancerMemberView,
    BalancerObservatoryView,
    ExpandedXrayConfig,
    groupBalancers,
} from '@common/helpers/balancer-observatory';
import { XRayConfig } from '@common/helpers/xray-config';
import { fail, ok, TResult } from '@common/types';
import { ERRORS } from '@libs/contracts/constants';

import { GetConfigProfileByUuidQuery } from '@modules/config-profiles/queries/get-config-profile-by-uuid';
import { GetSnippetsQuery } from '@modules/config-profiles/queries/get-snippets';
import { NodesEntity } from '@modules/nodes/entities/nodes.entity';
import { GetAllNodesQuery } from '@modules/nodes/queries/get-all-nodes';

import { INodesObservatoryNode, NodesObservatoryService } from './nodes-observatory.service';

const GROUP_CONCURRENCY = 20;

export interface INodesBalancerMember {
    tag: string;
    status: BalancerMemberView['status'];
    alive: boolean | null;
    delayMs: number | null;
    cost: number;
    score: number | null;
    healthPing: BalancerMemberView['healthPing'];
}

export interface INodesBalancer {
    tag: string;
    selector: string[];
    fallbackTag: string | null;
    strategy: string;
    expected: number;
    maxRtt: string | null;
    maxRttMs: number | null;
    baselines: string[];
    tolerance: number;
    empty: boolean;
    selected: string[];
    members: INodesBalancerMember[];
}

export interface INodesBalancersNode {
    nodeUuid: string;
    nodeName: string;
    profileName: string | null;
    ok: boolean;
    error: string | null;
    collectedAt: string | null;
    balancers: INodesBalancer[];
}

interface IExpandedProfile {
    name: string;
    config: ExpandedXrayConfig;
}

@Injectable()
export class NodesBalancersService {
    private readonly logger = new Logger(NodesBalancersService.name);

    constructor(
        private readonly queryBus: QueryBus,
        private readonly nodesObservatoryService: NodesObservatoryService,
    ) {}

    public async getNodesBalancers(): Promise<TResult<{ nodes: INodesBalancersNode[] }>> {
        try {
            const [observatoryResult, nodesResult, snippetsResult] = await Promise.all([
                this.nodesObservatoryService.getNodesObservatory(),
                this.queryBus.execute(new GetAllNodesQuery()),
                this.queryBus.execute(new GetSnippetsQuery()),
            ]);

            if (!observatoryResult.isOk || !nodesResult.isOk || !snippetsResult.isOk) {
                return fail(ERRORS.INTERNAL_SERVER_ERROR);
            }

            const snippetsMap = new Map<string, unknown>();
            for (const snippet of snippetsResult.response) {
                snippetsMap.set(snippet.name, snippet.snippet);
            }

            const nodesByUuid = new Map(nodesResult.response.map((node) => [node.uuid, node]));
            const profileCache = new Map<string, Promise<IExpandedProfile | null>>();

            const nodes = await pMap(
                observatoryResult.response.nodes,
                (snapshot) =>
                    this.collectNode(
                        snapshot,
                        nodesByUuid.get(snapshot.nodeUuid),
                        snippetsMap,
                        profileCache,
                    ),
                { concurrency: GROUP_CONCURRENCY },
            );

            return ok({ nodes });
        } catch (error) {
            this.logger.error(error);
            return fail(ERRORS.INTERNAL_SERVER_ERROR);
        }
    }

    private async collectNode(
        snapshot: INodesObservatoryNode,
        node: NodesEntity | undefined,
        snippetsMap: Map<string, unknown>,
        profileCache: Map<string, Promise<IExpandedProfile | null>>,
    ): Promise<INodesBalancersNode> {
        const base = {
            nodeUuid: snapshot.nodeUuid,
            nodeName: snapshot.nodeName,
            collectedAt: snapshot.collectedAt,
        };

        if (!snapshot.ok) {
            return {
                ...base,
                profileName: null,
                ok: false,
                error: snapshot.error,
                balancers: [],
            };
        }

        if (!node?.activeConfigProfileUuid) {
            return {
                ...base,
                profileName: null,
                ok: true,
                error: null,
                balancers: [],
            };
        }

        const profile = await this.loadProfile(
            node.activeConfigProfileUuid,
            snippetsMap,
            profileCache,
        );

        if (!profile) {
            return {
                ...base,
                profileName: null,
                ok: false,
                error: 'config profile unavailable',
                balancers: [],
            };
        }

        try {
            const grouped = groupBalancers(profile.config, snapshot.outbounds);
            return {
                ...base,
                profileName: profile.name,
                ok: true,
                error: null,
                balancers: grouped.map((balancer) => this.toBalancer(balancer)),
            };
        } catch (error) {
            this.logger.error(error);
            return {
                ...base,
                profileName: profile.name,
                ok: false,
                error: 'balancer grouping failed',
                balancers: [],
            };
        }
    }

    private loadProfile(
        uuid: string,
        snippetsMap: Map<string, unknown>,
        profileCache: Map<string, Promise<IExpandedProfile | null>>,
    ): Promise<IExpandedProfile | null> {
        const cached = profileCache.get(uuid);
        if (cached) {
            return cached;
        }

        const pending = this.expandProfile(uuid, snippetsMap);
        profileCache.set(uuid, pending);
        return pending;
    }

    private async expandProfile(
        uuid: string,
        snippetsMap: Map<string, unknown>,
    ): Promise<IExpandedProfile | null> {
        const profileResult = await this.queryBus.execute(new GetConfigProfileByUuidQuery(uuid));

        if (!profileResult.isOk) {
            return null;
        }

        const config = this.expandConfig(profileResult.response.config, snippetsMap);
        if (!config) {
            return null;
        }

        return {
            name: profileResult.response.name,
            config,
        };
    }

    private expandConfig(
        configInput: unknown,
        snippetsMap: Map<string, unknown>,
    ): ExpandedXrayConfig | null {
        if (!configInput || typeof configInput !== 'object' || Array.isArray(configInput)) {
            return null;
        }

        const cloned = structuredClone(configInput);

        try {
            const config = new XRayConfig(cloned);
            config.replaceSnippets(snippetsMap);
            return config.getConfig() as ExpandedXrayConfig;
        } catch (error) {
            this.logger.warn(
                `Falling back to snippet expansion without XRayConfig validation: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
            return this.expandSnippetsFallback(cloned, snippetsMap);
        }
    }

    private expandSnippetsFallback(
        configInput: object,
        snippetsMap: Map<string, unknown>,
    ): ExpandedXrayConfig | null {
        if (!configInput || typeof configInput !== 'object' || Array.isArray(configInput)) {
            return null;
        }

        const config = configInput as ExpandedXrayConfig;
        config.outbounds = this.expandSnippetArray(config.outbounds, snippetsMap);

        if (config.routing && typeof config.routing === 'object') {
            config.routing.balancers = this.expandSnippetArray(
                config.routing.balancers,
                snippetsMap,
            );
        }

        return config;
    }

    private expandSnippetArray(value: unknown, snippetsMap: Map<string, unknown>): unknown[] {
        if (!Array.isArray(value)) {
            return [];
        }

        const expanded: unknown[] = [];
        for (const item of value) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                expanded.push(item);
                continue;
            }

            const snippetName = (item as { snippet?: unknown }).snippet;
            if (typeof snippetName !== 'string') {
                expanded.push(item);
                continue;
            }

            const snippet = snippetsMap.get(snippetName);
            if (!snippet) {
                continue;
            }

            if (Array.isArray(snippet)) {
                expanded.push(...snippet);
            } else {
                expanded.push(snippet);
            }
        }

        return expanded;
    }

    private toBalancer(balancer: BalancerObservatoryView): INodesBalancer {
        const maxRtt = balancer.maxRtt ? balancer.maxRtt : null;

        return {
            tag: balancer.tag,
            selector: balancer.selector,
            fallbackTag: balancer.fallbackTag,
            strategy: balancer.strategy,
            expected: balancer.expected,
            maxRtt,
            maxRttMs: maxRtt ? balancer.maxRttMs : null,
            baselines: balancer.baselines,
            tolerance: balancer.tolerance,
            empty: balancer.empty,
            selected: balancer.selected,
            members: balancer.members.map((member) => ({
                tag: member.tag,
                status: member.status,
                alive: member.alive,
                delayMs: member.delayMs,
                cost: member.cost,
                score: member.status === 'NODATA' ? null : member.score,
                healthPing: member.healthPing,
            })),
        };
    }
}
