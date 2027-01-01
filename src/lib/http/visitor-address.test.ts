import { describe, expect, it } from 'vitest';
import { visitorAddress } from './visitor-address';

/** Which address a visitor is counted by. tests/middleware.test.ts has the limits that use it. */

describe('an IPv6 address', () => {
    it.each([
        ['as it is usually written', '2001:db8:1:2::1'],
        ['elsewhere in the same /64', '2001:db8:1:2:ffff:ffff:ffff:ffff'],
        ['in upper case', '2001:DB8:1:2::AB'],
        ['with leading zeros', '2001:0db8:0001:0002:0000:0000:0000:0001'],
        ['ending in dotted numbers', '2001:db8:1:2:3:4:203.0.113.7'],
    ])('%s counts by its /64', (_what, address) => {
        expect(visitorAddress(address)).toBe('2001:db8:1:2::/64');
    });

    // `::` stands for as many zero groups as are missing, so it can fall inside the first four.
    it.each([
        ['2001:db8::1', '2001:db8:0:0::/64'],
        ['2001:db8:0:0:1::1', '2001:db8:0:0::/64'],
        ['2001:db8::5:1:2:3:4', '2001:db8:0:5::/64'],
        ['2001::5:1:2:3:4', '2001:0:0:5::/64'],
        ['::5:6:1:2:3:4', '0:0:5:6::/64'],
        ['2001:db8:1:2::', '2001:db8:1:2::/64'],
        ['::1', '0:0:0:0::/64'],
    ])('%s counts as %s', (address, counted) => {
        expect(visitorAddress(address)).toBe(counted);
    });

    it.each([
        ['::ffff:0:203.0.113.7', '0:0:0:0::/64'],
        ['1::ffff:203.0.113.7', '1:0:0:0::/64'],
    ])('%s, which only resembles an IPv4 address written as IPv6, counts as %s', (address, counted) => {
        expect(visitorAddress(address)).toBe(counted);
    });

    it('in another /64 counts apart', () => {
        expect(visitorAddress('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');
    });
});

describe('an IPv4 address', () => {
    it.each([
        ['as it is', '203.0.113.7'],
        ['written as IPv6', '::ffff:203.0.113.7'],
        ['written as IPv6 in hex', '::ffff:cb00:7107'],
        ['written as IPv6 in full and in upper case', '0:0:0:0:0:FFFF:CB00:7107'],
    ])('%s counts by the IPv4 address', (_what, address) => {
        expect(visitorAddress(address)).toBe('203.0.113.7');
    });

    it.each([
        ['::ffff:203.0.113.8', '203.0.113.8'],
        ['::ffff:0.0.0.1', '0.0.0.1'],
        ['::ffff:10.0.255.0', '10.0.255.0'],
    ])('%s counts as %s', (address, counted) => {
        expect(visitorAddress(address)).toBe(counted);
    });
});

describe('text that is not an address', () => {
    it.each([
        'unknown',
        '198.51.100.94-123-1',
        'fe80::1%eth0',
        '1:2:3:4:5:6:7:8:9',
        '2001:db8:1:2',
        '[2001:db8::1]',
        '::ffff:203.0.113.999',
        // The URL parser alone would take each of these for 2001:db8::1.
        '2001:db8::1]/x',
        '2001:db8::1]#',
        'x@[2001:db8::1',
        '2001:db8\t::1',
        '',
    ])('%j counts as its whole text', (text) => {
        expect(visitorAddress(text)).toBe(text);
    });
});
