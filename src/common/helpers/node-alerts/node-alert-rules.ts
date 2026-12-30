export const NODE_ALERT = {
    CONNECTION_HOLD_MS: 3 * 60_000,
    CHANNEL_HOLD_MS: 10 * 60_000,
    LOAD_HOLD_MS: 30 * 60_000,
    BALANCER_HOLD_MS: 2 * 60_000,
    CHANNEL_PERCENT: 90,
    LOAD_PERCENT: 90,
    SAMPLE_STALE_MS: 3 * 60_000,
    DEFAULT_CHANNEL_LIMIT_BITS: 1_000_000_000,
} as const;

export interface ConnectionAlertState {
    lostAt: number;
    announced: boolean;
}

export interface HoldAlertState {
    since: number;
    alerted: boolean;
    lastSeen: number;
}

export interface BalancerLiveSample {
    tag: string;
    members: { alive: boolean | null }[];
}

export interface DegradedBalancer {
    tag: string;
    alive: number;
    total: number;
}

export function noteConnectionLoss(
    state: ConnectionAlertState | null,
    now: number,
): ConnectionAlertState {
    if (state) {
        return state;
    }

    return { lostAt: now, announced: false };
}

export function shouldAnnounceConnectionLost(
    state: ConnectionAlertState | null,
    now: number,
    holdMs: number = NODE_ALERT.CONNECTION_HOLD_MS,
): boolean {
    if (!state || state.announced) {
        return false;
    }

    return now - state.lostAt >= holdMs;
}

export function connectionRestoreKind(state: ConnectionAlertState | null): 'silent' | 'restored' {
    return state?.announced ? 'restored' : 'silent';
}

export function effectiveChannelLimitBits(storedBits: number | null | undefined): number {
    return storedBits && storedBits > 0 ? storedBits : NODE_ALERT.DEFAULT_CHANNEL_LIMIT_BITS;
}

export function channelUtilizationPercent(
    rxBytesPerSec: number,
    txBytesPerSec: number,
    channelLimitBitsPerSec: number | null | undefined,
): number {
    const ceilingBytesPerSec = effectiveChannelLimitBits(channelLimitBitsPerSec) / 8;
    if (ceilingBytesPerSec <= 0) {
        return 0;
    }

    const usedBytesPerSec = Math.max(rxBytesPerSec, txBytesPerSec);
    return Math.min(100, Math.round((usedBytesPerSec / ceilingBytesPerSec) * 100));
}

export function loadAveragePercent(loadAvg: number, cpus: number): number {
    return Math.round((loadAvg / Math.max(cpus, 1)) * 100);
}

export function degradedBalancers(balancers: BalancerLiveSample[]): DegradedBalancer[] {
    const degraded: DegradedBalancer[] = [];

    for (const balancer of balancers) {
        const total = balancer.members.length;
        if (total === 0) {
            continue;
        }

        const alive = balancer.members.filter((member) => member.alive === true).length;
        if (alive / total < 1 / 3) {
            degraded.push({ tag: balancer.tag, alive, total });
        }
    }

    return degraded;
}

export function advanceHoldAlert(
    state: HoldAlertState | null,
    active: boolean,
    now: number,
    holdMs: number,
    staleMs: number = NODE_ALERT.SAMPLE_STALE_MS,
): { state: HoldAlertState | null; announce: boolean; recover: boolean } {
    if (!active) {
        return {
            state: null,
            announce: false,
            recover: state?.alerted === true,
        };
    }

    const stale = state !== null && now - state.lastSeen > staleMs;
    if (!state || (stale && !state.alerted)) {
        return {
            state: { since: now, alerted: false, lastSeen: now },
            announce: false,
            recover: false,
        };
    }

    const announce = !state.alerted && now - state.since >= holdMs;

    return {
        state: {
            since: state.since,
            alerted: state.alerted || announce,
            lastSeen: now,
        },
        announce,
        recover: false,
    };
}
