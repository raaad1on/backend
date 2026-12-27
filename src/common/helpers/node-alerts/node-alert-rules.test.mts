import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    NODE_ALERT,
    advanceHoldAlert,
    channelUtilizationPercent,
    connectionRestoreKind,
    degradedBalancers,
    loadAveragePercent,
    noteConnectionLoss,
    shouldAnnounceConnectionLost,
} from './node-alert-rules';

describe('connection flap hold', () => {
    it('keeps a short disconnect silent and restores without a pair of alerts', () => {
        const started = noteConnectionLoss(null, 1_000);
        assert.equal(shouldAnnounceConnectionLost(started, 1_000 + 60_000), false);
        assert.equal(connectionRestoreKind(started), 'silent');
    });

    it('announces loss only after the hold and then restores', () => {
        const started = noteConnectionLoss(null, 1_000);
        const later = 1_000 + NODE_ALERT.CONNECTION_HOLD_MS;
        assert.equal(shouldAnnounceConnectionLost(started, later), true);

        const announced = { ...started, announced: true };
        assert.equal(shouldAnnounceConnectionLost(announced, later + 10_000), false);
        assert.equal(connectionRestoreKind(announced), 'restored');
    });

    it('does not move the loss timestamp on repeated failures', () => {
        const started = noteConnectionLoss(null, 5_000);
        const repeated = noteConnectionLoss(started, 25_000);
        assert.equal(repeated.lostAt, 5_000);
    });
});

describe('metric hold', () => {
    it('starts the window on the first bad sample and announces after the hold', () => {
        let state = advanceHoldAlert(null, true, 0, NODE_ALERT.CHANNEL_HOLD_MS).state;
        assert.equal(state?.since, 0);

        for (let now = 30_000; now < NODE_ALERT.CHANNEL_HOLD_MS; now += 30_000) {
            const step = advanceHoldAlert(state, true, now, NODE_ALERT.CHANNEL_HOLD_MS);
            assert.equal(step.announce, false);
            state = step.state;
        }

        const due = advanceHoldAlert(
            state,
            true,
            NODE_ALERT.CHANNEL_HOLD_MS,
            NODE_ALERT.CHANNEL_HOLD_MS,
        );
        assert.equal(due.announce, true);
        assert.equal(due.state?.alerted, true);

        const again = advanceHoldAlert(
            due.state,
            true,
            NODE_ALERT.CHANNEL_HOLD_MS + 30_000,
            NODE_ALERT.CHANNEL_HOLD_MS,
        );
        assert.equal(again.announce, false);
    });

    it('resets the window when the metric recovers before the hold', () => {
        const first = advanceHoldAlert(null, true, 0, NODE_ALERT.LOAD_HOLD_MS);
        const recovered = advanceHoldAlert(first.state, false, 60_000, NODE_ALERT.LOAD_HOLD_MS);
        assert.equal(recovered.announce, false);
        assert.equal(recovered.recover, false);
        assert.equal(recovered.state, null);
    });

    it('recovers only after an announced alert', () => {
        const announced = advanceHoldAlert(
            { since: 0, alerted: true, lastSeen: 0 },
            false,
            1_000,
            NODE_ALERT.LOAD_HOLD_MS,
        );
        assert.equal(announced.recover, true);
        assert.equal(announced.state, null);
    });

    it('restarts an unannounced window after a stale gap', () => {
        const first = advanceHoldAlert(null, true, 0, NODE_ALERT.CHANNEL_HOLD_MS);
        const stale = advanceHoldAlert(
            first.state,
            true,
            NODE_ALERT.SAMPLE_STALE_MS + 1,
            NODE_ALERT.CHANNEL_HOLD_MS,
        );
        assert.equal(stale.announce, false);
        assert.equal(stale.state?.since, NODE_ALERT.SAMPLE_STALE_MS + 1);
    });
});

describe('metric thresholds', () => {
    it('uses the guaranteed channel ceiling and the busiest direction', () => {
        const percent = channelUtilizationPercent(50_000_000, 120_000_000, 1_000_000_000);
        assert.equal(percent, 96);
        assert.equal(channelUtilizationPercent(10, 10, null) < 90, true);
    });

    it('treats load average as a percent of cores', () => {
        assert.equal(loadAveragePercent(3.7, 4), 93);
        assert.equal(loadAveragePercent(3.6, 4), 90);
    });

    it('flags a balancer only when live outbounds are below one third', () => {
        const degraded = degradedBalancers([
            {
                tag: 'edge',
                members: [{ alive: false }, { alive: false }, { alive: false }],
            },
            {
                tag: 'ok',
                members: [{ alive: true }, { alive: false }, { alive: null }],
            },
            { tag: 'empty', members: [] },
        ]);

        assert.deepEqual(degraded, [{ tag: 'edge', alive: 0, total: 3 }]);
        assert.deepEqual(
            degradedBalancers([
                {
                    tag: 'quarter',
                    members: [
                        { alive: true },
                        { alive: false },
                        { alive: false },
                        { alive: false },
                    ],
                },
            ]),
            [{ tag: 'quarter', alive: 1, total: 4 }],
        );
        assert.deepEqual(
            degradedBalancers([
                {
                    tag: 'exactly-third',
                    members: [{ alive: true }, { alive: false }, { alive: false }],
                },
            ]),
            [],
        );
    });
});
