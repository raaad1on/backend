export type BalancerMemberStatus = 'IN' | 'RANK' | 'RTT' | 'FAIL' | 'DEAD' | 'NODATA';

export interface ObservatoryHealthPing {
    all: number;
    fail: number;
    averageNs: number;
    deviationNs: number;
    minNs: number;
    maxNs: number;
}

export interface ObservatoryOutbound {
    tag: string;
    alive: boolean;
    delayMs: number;
    lastSeenTime: number;
    lastTryTime: number;
    healthPing: ObservatoryHealthPing | null;
}

export interface BalancerCostRule {
    regexp: boolean;
    match: string;
    value: number;
}

export interface BalancerMemberView {
    tag: string;
    status: BalancerMemberStatus;
    alive: boolean | null;
    delayMs: number | null;
    cost: number;
    score: number;
    healthPing: ObservatoryHealthPing | null;
}

export interface BalancerObservatoryView {
    tag: string;
    selector: string[];
    fallbackTag: string | null;
    strategy: string;
    expected: number;
    maxRtt: string;
    maxRttMs: number;
    baselines: string[];
    tolerance: number;
    empty: boolean;
    selected: string[];
    members: BalancerMemberView[];
}

export interface ExpandedXrayConfig {
    routing?: {
        balancers?: unknown;
        [key: string]: unknown;
    } | null;
    outbounds?: unknown;
    [key: string]: unknown;
}
