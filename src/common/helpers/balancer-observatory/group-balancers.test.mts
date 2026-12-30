import type { ExpandedXrayConfig, ObservatoryHealthPing, ObservatoryOutbound } from './types';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { durationToMsTrunc, groupBalancers, parseGoDurationNs } from './index';

function ping(
    deviationNs: number,
    extras: Partial<ObservatoryHealthPing> = {},
): ObservatoryHealthPing {
    return {
        all: extras.all ?? 10,
        fail: extras.fail ?? 0,
        averageNs: extras.averageNs ?? deviationNs * 4,
        deviationNs,
        minNs: extras.minNs ?? 0,
        maxNs: extras.maxNs ?? deviationNs * 8,
    };
}

function outbound(tag: string, extras: Partial<ObservatoryOutbound> = {}): ObservatoryOutbound {
    return {
        tag,
        alive: extras.alive ?? true,
        delayMs: extras.delayMs ?? 80,
        lastSeenTime: extras.lastSeenTime ?? 1,
        lastTryTime: extras.lastTryTime ?? 1,
        healthPing: extras.healthPing === undefined ? ping(12_000_000) : extras.healthPing,
    };
}

function profile(overrides: Record<string, unknown> = {}): ExpandedXrayConfig {
    return {
        routing: {
            balancers: [
                {
                    tag: 'EU-Balancer',
                    selector: ['de', 'nl'],
                    fallbackTag: 'fallback-loop-se',
                    strategy: {
                        type: 'leastLoad',
                        settings: {
                            expected: 2,
                            maxRTT: '800ms',
                            baselines: [],
                            tolerance: 0,
                            costs: [{ regexp: true, match: '.*xhttp.*', value: 10000 }],
                            ...overrides,
                        },
                    },
                },
            ],
        },
        outbounds: [
            { tag: 'de07-raw' },
            { tag: 'de07-xhttp' },
            { tag: 'nl06-raw' },
            { tag: '1de19-raw' },
            { tag: 'fallback-loop-se' },
        ],
    };
}

describe('duration parsing', () => {
    it('converts 800ms and 1s with Go Milliseconds truncation', () => {
        assert.equal(parseGoDurationNs('800ms'), 800_000_000);
        assert.equal(durationToMsTrunc('800ms'), 800);
        assert.equal(parseGoDurationNs('1s'), 1_000_000_000);
        assert.equal(durationToMsTrunc('1s'), 1000);
        assert.equal(durationToMsTrunc('1.9ms'), 1);
        assert.equal(durationToMsTrunc(''), 0);
        assert.equal(durationToMsTrunc('0s'), 0);
    });
});

describe('groupBalancers', () => {
    it('matches selector prefixes de vs 1de', () => {
        const de = groupBalancers(profile(), [
            outbound('de07-raw'),
            outbound('de07-xhttp'),
            outbound('1de19-raw'),
        ]);
        const deTags = de[0].members.map((member) => member.tag).sort();
        assert.deepEqual(deTags, ['de07-raw', 'de07-xhttp', 'nl06-raw']);

        const numbered = groupBalancers(
            {
                ...profile(),
                routing: {
                    balancers: [
                        {
                            tag: 'Numbered',
                            selector: ['1de'],
                            strategy: { type: 'leastLoad', settings: { expected: 1 } },
                        },
                    ],
                },
            },
            [outbound('de07-raw'), outbound('1de19-raw')],
        );
        assert.deepEqual(
            numbered[0].members.map((member) => member.tag),
            ['1de19-raw'],
        );
    });

    it('marks delayMs >= maxRTT as RTT and keeps it out of selected', () => {
        const result = groupBalancers(profile({ expected: 3 }), [
            outbound('de07-raw', { delayMs: 800, healthPing: ping(10_000_000) }),
            outbound('nl06-raw', { delayMs: 799, healthPing: ping(11_000_000) }),
            outbound('de07-xhttp', { delayMs: 100, healthPing: ping(9_000_000) }),
        ]);
        const byTag = Object.fromEntries(result[0].members.map((member) => [member.tag, member]));
        assert.equal(byTag['de07-raw'].status, 'RTT');
        assert.equal(result[0].selected.includes('de07-raw'), false);
        assert.equal(byTag['nl06-raw'].status, 'IN');
        assert.equal(result[0].maxRtt, '800ms');
        assert.equal(result[0].maxRttMs, 800);
    });

    it('ranks xHTTP cost 10000 below raw at similar stdev', () => {
        const result = groupBalancers(profile({ expected: 1, maxRTT: '1s' }), [
            outbound('de07-raw', { healthPing: ping(10_000_000) }),
            outbound('de07-xhttp', { healthPing: ping(10_000_000) }),
            outbound('nl06-raw', { alive: false }),
        ]);
        assert.equal(result[0].members.find((member) => member.tag === 'de07-xhttp')?.cost, 10000);
        assert.equal(result[0].members.find((member) => member.tag === 'de07-raw')?.cost, 1);
        assert.deepEqual(result[0].selected, ['de07-raw']);
        const ranked = result[0].members.filter(
            (member) => member.status === 'IN' || member.status === 'RANK',
        );
        assert.equal(ranked[0].tag, 'de07-raw');
        assert.equal(ranked[1].tag, 'de07-xhttp');
        assert.ok(ranked[1].score > ranked[0].score);
    });

    it('selects by expected and baselines', () => {
        const observations = [
            outbound('de07-raw', { healthPing: ping(1_000_000, { averageNs: 10_000_000 }) }),
            outbound('nl06-raw', { healthPing: ping(2_000_000, { averageNs: 20_000_000 }) }),
            outbound('de07-xhttp', { healthPing: ping(1_000_000, { averageNs: 10_000_000 }) }),
        ];

        const filled = groupBalancers(
            profile({ expected: 3, baselines: ['1.5ms'], costs: [] }),
            observations,
        );
        assert.deepEqual(filled[0].selected, ['de07-raw', 'de07-xhttp', 'nl06-raw']);

        const baselineWide = groupBalancers(
            profile({ expected: 1, baselines: ['3ms'], costs: [] }),
            observations,
        );
        assert.deepEqual(baselineWide[0].selected, ['de07-raw', 'de07-xhttp', 'nl06-raw']);

        const firstN = groupBalancers(
            profile({ expected: 2, baselines: [], costs: [] }),
            observations,
        );
        assert.equal(firstN[0].selected.length, 2);
        assert.deepEqual(firstN[0].selected, ['de07-raw', 'de07-xhttp']);
    });

    it('returns different selected pools for two observatory snapshots of the same profile', () => {
        const config = profile({ expected: 1, costs: [] });
        const first = groupBalancers(config, [
            outbound('de07-raw', { healthPing: ping(5_000_000) }),
            outbound('nl06-raw', { healthPing: ping(20_000_000) }),
        ]);
        const second = groupBalancers(config, [
            outbound('de07-raw', { healthPing: ping(20_000_000) }),
            outbound('nl06-raw', { healthPing: ping(5_000_000) }),
        ]);
        assert.deepEqual(first[0].selected, ['de07-raw']);
        assert.deepEqual(second[0].selected, ['nl06-raw']);
        assert.notDeepEqual(first[0].selected, second[0].selected);
    });

    it('sets empty true when the selected pool is empty', () => {
        const result = groupBalancers(profile(), [
            outbound('de07-raw', { alive: false }),
            outbound('nl06-raw', { delayMs: 900 }),
            outbound('de07-xhttp', { alive: false }),
        ]);
        assert.equal(result[0].empty, true);
        assert.deepEqual(result[0].selected, []);
        assert.equal(result[0].fallbackTag, 'fallback-loop-se');
    });

    it('does not include fallbackTag unless the selector matches', () => {
        const unmatched = groupBalancers(profile(), [
            outbound('de07-raw'),
            outbound('fallback-loop-se'),
        ]);
        assert.equal(
            unmatched[0].members.some((member) => member.tag === 'fallback-loop-se'),
            false,
        );
        assert.equal(unmatched[0].fallbackTag, 'fallback-loop-se');

        const matched = groupBalancers(
            {
                routing: {
                    balancers: [
                        {
                            tag: 'EU-Balancer',
                            selector: ['de'],
                            fallbackTag: 'de-fallback',
                            strategy: { type: 'leastLoad', settings: { expected: 2 } },
                        },
                    ],
                },
                outbounds: [{ tag: 'de07-raw' }, { tag: 'de-fallback' }],
            },
            [outbound('de07-raw'), outbound('de-fallback')],
        );
        assert.equal(
            matched[0].members.some((member) => member.tag === 'de-fallback'),
            true,
        );
    });

    it('includes observatory tags that match selector even if missing from the profile', () => {
        const result = groupBalancers(profile({ expected: 5, costs: [] }), [
            outbound('de07-raw'),
            outbound('de99-raw'),
        ]);
        assert.equal(
            result[0].members.some((member) => member.tag === 'de99-raw'),
            true,
        );
        assert.equal(
            result[0].members.find((member) => member.tag === 'nl06-raw')?.status,
            'NODATA',
        );
        assert.equal(result[0].members.find((member) => member.tag === 'nl06-raw')?.alive, null);
    });

    it('uses maxRTT 1s as 1000ms', () => {
        const result = groupBalancers(profile({ maxRTT: '1s', expected: 3, costs: [] }), [
            outbound('de07-raw', { delayMs: 1000 }),
            outbound('nl06-raw', { delayMs: 999 }),
        ]);
        assert.equal(result[0].maxRttMs, 1000);
        assert.equal(result[0].members.find((member) => member.tag === 'de07-raw')?.status, 'RTT');
        assert.equal(result[0].selected.includes('nl06-raw'), true);
    });
});
