export function latestInstant(times: readonly (string | null | undefined)[]): string | null {
    let latest: string | null = null;
    for (const time of times) {
        if (!time || !Number.isFinite(Date.parse(time))) return null;
        if (!latest || Date.parse(time) > Date.parse(latest)) latest = time;
    }
    return latest;
}
