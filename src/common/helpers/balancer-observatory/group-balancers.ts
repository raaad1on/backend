import type {
    BalancerCostRule,
    BalancerMemberStatus,
    BalancerMemberView,
    BalancerObservatoryView,
    ExpandedXrayConfig,
    ObservatoryHealthPing,
    ObservatoryOutbound,
} from './types';

import { durationToMsTrunc, parseGoDurationNs } from './duration';

const REJECT_ORDER: Record<string, number> = {
    RTT: 0,
    FAIL: 1,
    DEAD: 2,
    NODATA: 3,
};

const NUMBER_IN_FRAGMENT = /\d+(\.\d+)?/;

interface ParsedBalancer {
    tag: string;
    selector: string[];
    fallbackTag: string | null;
    strategy: string;
    expected: number;
    maxRtt: string;
    maxRttMs: number;
    baselines: string[];
    baselineNs: number[];
    tolerance: number;
    costs: BalancerCostRule[];
}

interface QualifiedMember {
    tag: string;
    status: BalancerMemberStatus;
    alive: boolean | null;
    delayMs: number | null;
    cost: number;
    score: number;
    healthPing: ObservatoryHealthPing | null;
    averageNs: number;
    fail: number;
    samples: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    return null;
}

function asString(value: unknown, fallback = ''): string {
    return typeof value === 'string' ? value : fallback;
}

function asFiniteNumber(value: unknown, fallback = 0): number {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
            return parsed;
        }
    }
    return fallback;
}

function asStringList(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter((item): item is string => typeof item === 'string');
}

function matchesSelector(tag: string, selector: string[]): boolean {
    return selector.some((prefix) => prefix.length > 0 && tag.startsWith(prefix));
}

function parseHealthPing(value: unknown): ObservatoryHealthPing | null {
    const ping = asRecord(value);
    if (!ping) {
        return null;
    }
    return {
        all: asFiniteNumber(ping.all),
        fail: asFiniteNumber(ping.fail),
        averageNs: asFiniteNumber(ping.averageNs),
        deviationNs: asFiniteNumber(ping.deviationNs),
        minNs: asFiniteNumber(ping.minNs),
        maxNs: asFiniteNumber(ping.maxNs),
    };
}

function parseObservatory(
    observatory: readonly ObservatoryOutbound[] | null | undefined,
): Map<string, ObservatoryOutbound> {
    const rows = new Map<string, ObservatoryOutbound>();
    if (!Array.isArray(observatory)) {
        return rows;
    }
    for (const item of observatory) {
        const record = asRecord(item);
        if (!record) {
            continue;
        }
        const tag = asString(record.tag);
        if (!tag || rows.has(tag)) {
            continue;
        }
        rows.set(tag, {
            tag,
            alive: Boolean(record.alive),
            delayMs: asFiniteNumber(record.delayMs),
            lastSeenTime: asFiniteNumber(record.lastSeenTime),
            lastTryTime: asFiniteNumber(record.lastTryTime),
            healthPing: parseHealthPing(record.healthPing),
        });
    }
    return rows;
}

function parseOutboundTags(config: ExpandedXrayConfig | null | undefined): string[] {
    const tags: string[] = [];
    const seen = new Set<string>();
    const outbounds = config?.outbounds;
    if (!Array.isArray(outbounds)) {
        return tags;
    }
    for (const item of outbounds) {
        const record = asRecord(item);
        const tag = record ? asString(record.tag) : '';
        if (!tag || seen.has(tag)) {
            continue;
        }
        seen.add(tag);
        tags.push(tag);
    }
    return tags;
}

function parseCosts(value: unknown): BalancerCostRule[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const costs: BalancerCostRule[] = [];
    for (const item of value) {
        const record = asRecord(item);
        if (!record) {
            continue;
        }
        costs.push({
            regexp: Boolean(record.regexp),
            match: asString(record.match),
            value: asFiniteNumber(record.value),
        });
    }
    return costs;
}

function parseBalancer(value: unknown): ParsedBalancer | null {
    const record = asRecord(value);
    if (!record) {
        return null;
    }

    const strategyValue = record.strategy;
    let strategy = 'leastLoad';
    let settings: Record<string, unknown> | null = null;
    if (typeof strategyValue === 'string' && strategyValue) {
        strategy = strategyValue;
    } else {
        const strategyRecord = asRecord(strategyValue);
        if (strategyRecord) {
            const type = asString(strategyRecord.type);
            if (type) {
                strategy = type;
            }
            settings = asRecord(strategyRecord.settings);
        }
    }

    const maxRttRaw = settings?.maxRTT ?? settings?.maxRtt;
    const maxRtt =
        typeof maxRttRaw === 'string' ? maxRttRaw : maxRttRaw == null ? '' : String(maxRttRaw);
    const baselines = asStringList(settings?.baselines);
    const fallback = record.fallbackTag;

    return {
        tag: asString(record.tag, '?'),
        selector: asStringList(record.selector),
        fallbackTag: typeof fallback === 'string' && fallback ? fallback : null,
        strategy,
        expected: Math.trunc(asFiniteNumber(settings?.expected)),
        maxRtt,
        maxRttMs: durationToMsTrunc(maxRttRaw ?? maxRtt),
        baselines,
        baselineNs: baselines.map((item) => parseGoDurationNs(item)).filter((ns) => ns > 0),
        tolerance: asFiniteNumber(settings?.tolerance),
        costs: parseCosts(settings?.costs),
    };
}

function collectMemberTags(
    selector: string[],
    outboundTags: string[],
    observatory: Map<string, ObservatoryOutbound>,
): string[] {
    const tags: string[] = [];
    const seen = new Set<string>();
    for (const tag of outboundTags) {
        if (!seen.has(tag) && matchesSelector(tag, selector)) {
            seen.add(tag);
            tags.push(tag);
        }
    }
    for (const tag of observatory.keys()) {
        if (!seen.has(tag) && matchesSelector(tag, selector)) {
            seen.add(tag);
            tags.push(tag);
        }
    }
    return tags;
}

function costFor(tag: string, rules: BalancerCostRule[]): number {
    for (const rule of rules) {
        let matched = '';
        if (rule.regexp) {
            try {
                const found = new RegExp(rule.match).exec(tag);
                if (!found) {
                    continue;
                }
                matched = found[0];
            } catch {
                continue;
            }
        } else if (tag.includes(rule.match)) {
            matched = rule.match;
        } else {
            continue;
        }

        if (rule.value > 0) {
            return rule.value;
        }
        const number = NUMBER_IN_FRAGMENT.exec(matched);
        return number ? Number(number[0]) : 1;
    }
    return 1;
}

function qualify(
    obs: ObservatoryOutbound | undefined,
    maxRttMs: number,
    tolerance: number,
): BalancerMemberStatus | '' {
    if (!obs) {
        return 'NODATA';
    }
    if (!obs.alive) {
        return 'DEAD';
    }
    if (maxRttMs && obs.delayMs >= maxRttMs) {
        return 'RTT';
    }
    const samples = obs.healthPing?.all ?? 0;
    const fail = obs.healthPing?.fail ?? 0;
    if (tolerance > 0 && samples > 0 && fail / samples > tolerance) {
        return 'FAIL';
    }
    return '';
}

function scoreFor(obs: ObservatoryOutbound, cost: number): number {
    const base = obs.healthPing ? obs.healthPing.deviationNs : obs.delayMs * 1_000_000;
    return Math.trunc(base * Math.sqrt(cost));
}

function compareQualified(left: QualifiedMember, right: QualifiedMember): number {
    if (left.score !== right.score) {
        return left.score - right.score;
    }
    if (left.averageNs !== right.averageNs) {
        return left.averageNs - right.averageNs;
    }
    if (left.fail !== right.fail) {
        return left.fail - right.fail;
    }
    if (left.samples !== right.samples) {
        return right.samples - left.samples;
    }
    if (left.tag < right.tag) {
        return -1;
    }
    if (left.tag > right.tag) {
        return 1;
    }
    return 0;
}

function selectLeastLoad(
    qualified: QualifiedMember[],
    expected: number,
    baselineNs: number[],
): QualifiedMember[] {
    if (qualified.length === 0) {
        return [];
    }
    if (expected > qualified.length) {
        return qualified.slice();
    }

    const want = expected > 0 ? expected : 1;
    if (baselineNs.length === 0) {
        return qualified.slice(0, want);
    }

    let count = 0;
    for (const baseline of baselineNs) {
        let index = count;
        while (index < qualified.length) {
            if (qualified[index].score >= baseline) {
                break;
            }
            count = index + 1;
            index += 1;
        }
        if (count >= want) {
            break;
        }
    }
    if (expected > 0 && count < expected) {
        count = expected;
    }
    return qualified.slice(0, count);
}

function toMemberView(member: QualifiedMember): BalancerMemberView {
    return {
        tag: member.tag,
        status: member.status,
        alive: member.alive,
        delayMs: member.delayMs,
        cost: member.cost,
        score: member.score,
        healthPing: member.healthPing,
    };
}

function buildMember(
    tag: string,
    obs: ObservatoryOutbound | undefined,
    balancer: ParsedBalancer,
): QualifiedMember {
    const cost = costFor(tag, balancer.costs);
    const reason = qualify(obs, balancer.maxRttMs, balancer.tolerance);
    if (!obs) {
        return {
            tag,
            status: 'NODATA',
            alive: null,
            delayMs: null,
            cost,
            score: 0,
            healthPing: null,
            averageNs: 0,
            fail: 0,
            samples: 0,
        };
    }

    const healthPing = obs.healthPing;
    return {
        tag,
        status: reason || 'RANK',
        alive: obs.alive,
        delayMs: obs.delayMs,
        cost,
        score: scoreFor(obs, cost),
        healthPing,
        averageNs: healthPing ? healthPing.averageNs : obs.delayMs * 1_000_000,
        fail: healthPing?.fail ?? 0,
        samples: healthPing?.all ?? 0,
    };
}

function groupOneBalancer(
    balancer: ParsedBalancer,
    outboundTags: string[],
    observatory: Map<string, ObservatoryOutbound>,
): BalancerObservatoryView {
    const memberTags = collectMemberTags(balancer.selector, outboundTags, observatory);
    const qualified: QualifiedMember[] = [];
    const rejected: QualifiedMember[] = [];

    for (const tag of memberTags) {
        const member = buildMember(tag, observatory.get(tag), balancer);
        if (member.status === 'RANK') {
            qualified.push(member);
        } else {
            rejected.push(member);
        }
    }

    qualified.sort(compareQualified);
    const chosen =
        balancer.strategy.toLowerCase() === 'leastload'
            ? selectLeastLoad(qualified, balancer.expected, balancer.baselineNs)
            : qualified.slice();
    const chosenTags = new Set(chosen.map((member) => member.tag));
    for (const member of qualified) {
        member.status = chosenTags.has(member.tag) ? 'IN' : 'RANK';
    }

    rejected.sort((left, right) => {
        const order = (REJECT_ORDER[left.status] ?? 9) - (REJECT_ORDER[right.status] ?? 9);
        if (order !== 0) {
            return order;
        }
        if (left.tag < right.tag) {
            return -1;
        }
        if (left.tag > right.tag) {
            return 1;
        }
        return 0;
    });

    const selected = chosen.map((member) => member.tag);
    return {
        tag: balancer.tag,
        selector: balancer.selector,
        fallbackTag: balancer.fallbackTag,
        strategy: balancer.strategy,
        expected: balancer.expected,
        maxRtt: balancer.maxRtt,
        maxRttMs: balancer.maxRttMs,
        baselines: balancer.baselines,
        tolerance: balancer.tolerance,
        empty: selected.length === 0,
        selected,
        members: [...qualified, ...rejected].map(toMemberView),
    };
}

export function groupBalancers(
    config: ExpandedXrayConfig | null | undefined,
    observatory: readonly ObservatoryOutbound[] | null | undefined,
): BalancerObservatoryView[] {
    const outboundTags = parseOutboundTags(config);
    const observations = parseObservatory(observatory);
    const rawBalancers = config?.routing?.balancers;
    if (!Array.isArray(rawBalancers)) {
        return [];
    }

    const views: BalancerObservatoryView[] = [];
    for (const item of rawBalancers) {
        const balancer = parseBalancer(item);
        if (!balancer) {
            continue;
        }
        views.push(groupOneBalancer(balancer, outboundTags, observations));
    }
    return views;
}
