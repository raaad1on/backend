const UNIT_NS: Record<string, number> = {
    ns: 1,
    us: 1_000,
    µs: 1_000,
    μs: 1_000,
    ms: 1_000_000,
    s: 1_000_000_000,
    m: 60_000_000_000,
    h: 3_600_000_000_000,
};

const UNIT_NAMES = Object.keys(UNIT_NS).sort((left, right) => right.length - left.length);

function isDigit(char: string): boolean {
    return char >= '0' && char <= '9';
}

/**
 * Parse a Go `time.Duration` string into nanoseconds.
 * Invalid or empty values return 0, matching balancer.sh.
 */
export function parseGoDurationNs(value: unknown): number {
    if (value == null || value === false) {
        return 0;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.trunc(value);
    }

    const original = String(value).trim();
    if (!original || original === '0') {
        return 0;
    }

    let text = original;
    let negative = false;
    if (text[0] === '-' || text[0] === '+') {
        negative = text[0] === '-';
        text = text.slice(1);
    }
    if (text === '0') {
        return 0;
    }
    if (!text) {
        return 0;
    }

    let total = 0;
    while (text.length > 0) {
        if (text[0] !== '.' && !isDigit(text[0])) {
            return 0;
        }

        let index = 0;
        let whole = 0;
        let sawWhole = false;
        while (index < text.length && isDigit(text[index])) {
            sawWhole = true;
            whole = whole * 10 + (text.charCodeAt(index) - 48);
            index += 1;
        }

        let fraction = 0;
        let scale = 1;
        let sawFraction = false;
        if (index < text.length && text[index] === '.') {
            index += 1;
            while (index < text.length && isDigit(text[index])) {
                sawFraction = true;
                fraction = fraction * 10 + (text.charCodeAt(index) - 48);
                scale *= 10;
                index += 1;
            }
        }
        if (!sawWhole && !sawFraction) {
            return 0;
        }

        const rest = text.slice(index);
        const unit = UNIT_NAMES.find((name) => rest.startsWith(name));
        if (!unit) {
            return 0;
        }

        const unitNs = UNIT_NS[unit];
        total += whole * unitNs + Math.trunc(fraction * (unitNs / scale));
        text = rest.slice(unit.length);
    }

    return negative ? -total : total;
}

/** Match Go `time.Duration.Milliseconds`: integer nanoseconds / 1_000_000. */
export function durationToMsTrunc(value: unknown): number {
    return Math.trunc(parseGoDurationNs(value) / 1_000_000);
}
