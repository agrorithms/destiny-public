/**
 * The address a rate limit counts a visitor by.
 *
 * An IPv6 connection is given a whole /64 and its devices move about inside it, so it counts as one
 * visitor: `2001:db8:1:2::1` counts as `2001:db8:1:2::/64`. An IPv4 address counts as itself, also
 * when it is written as IPv6 (`::ffff:203.0.113.7`). Text that is not an address counts as it is.
 */
export function visitorAddress(address: string): string {
    const ipv6 = normaliseIpv6(address);
    if (ipv6 === null) return address;

    const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(ipv6);
    if (mapped) return dottedIpv4(mapped[1], mapped[2]);

    // `::` stands for as many zero groups as are missing from the eight.
    const zeros = '0:'.repeat(8 - groupsIn(ipv6).length);
    return `${groupsIn(ipv6.replace('::', `:${zeros}`)).slice(0, 4).join(':')}::/64`;
}

/** The groups written out in an IPv6 address, without the gap that `::` leaves. */
function groupsIn(ipv6: string): string[] {
    return ipv6.split(':').filter(Boolean);
}

/** The one standard spelling of an IPv6 address, or null for anything else. Uses URL because middleware has no node:net. */
function normaliseIpv6(text: string): string | null {
    // URL would read a bracket or a slash as the end of the address and ignore the rest.
    if (!/^[0-9a-f:.]+$/i.test(text)) return null;
    try {
        return new URL(`http://[${text}]/`).hostname.slice(1, -1);
    } catch {
        return null;
    }
}

/** `cb00` and `7107` to `203.0.113.7`. */
function dottedIpv4(high: string, low: string): string {
    return [high, low]
        .map((group) => parseInt(group, 16))
        .flatMap((value) => [value >> 8, value & 0xff])
        .join('.');
}
