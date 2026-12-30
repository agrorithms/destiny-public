import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { archiveCacheControl } from '@/lib/http/cache';

interface RateLimitEntry {
    count: number;
    resetAt: number;
}

interface RateLimitRule {
    bucket: string;
    limit: number;
    windowMs: number;
}

/** API routes with no rate limit, by exact path. Only for a route that is cheap however often it's called. */
const UNLIMITED_API_PATHS: ReadonlySet<string> = new Set([
    // Answers from a 15-second in-process copy, and every open page polls it.
    '/api/live-stats',
    // Answers from a 15-second in-process copy, and every open homepage polls it.
    '/api/recent-finishes',
    // Reads no database: the raid list is a constant.
    '/api/raids',
]);

/** Failed logins to the admin page. Once an address is over the limit, the page refuses it whatever it sends. */
const ADMIN_LOGIN_FAILURES: RateLimitRule = { bucket: 'admin-login-failures', limit: 10, windowMs: 15 * 60_000 };

const rateLimitStore = new Map<string, RateLimitEntry>();
let lastPruneAt = 0;

const noStoreHeaders = {
    'Cache-Control': 'no-store',
};

function unauthorizedResponse() {
    return new NextResponse('Authentication required', {
        status: 401,
        headers: {
            ...noStoreHeaders,
            'WWW-Authenticate': 'Basic realm="Admin Stats"',
        },
    });
}

/** The answer to a request for the admin page that may not see it, or null for one that may. */
function refuseAdminStats(request: NextRequest): NextResponse | null {
    const expectedPassword = process.env.ADMIN_STATS_PASSWORD;
    if (!expectedPassword) {
        return new NextResponse('Admin password is not configured.', {
            status: 503,
            headers: noStoreHeaders,
        });
    }

    const now = Date.now();
    pruneExpiredBuckets(now);

    const failures = getBucket(ADMIN_LOGIN_FAILURES, getClientIp(request), now);
    if (isOverLimit(failures)) return rateLimitResponse(failures, now);

    const auth = request.headers.get('authorization');
    const refusal = refuseLogin(auth, expectedPassword);
    // A request that sent no login isn't a failure: every browser's first visit is like that.
    if (refusal && auth !== null) countRequest(failures);
    return refusal;
}

function refuseLogin(auth: string | null, expectedPassword: string): NextResponse | null {
    const expectedUsername = process.env.ADMIN_STATS_USERNAME || 'admin';

    if (!auth || !auth.startsWith('Basic ')) {
        return unauthorizedResponse();
    }

    const encoded = auth.slice(6);
    let decoded = '';
    try {
        decoded = atob(encoded);
    } catch {
        return unauthorizedResponse();
    }

    const separatorIndex = decoded.indexOf(':');
    if (separatorIndex === -1) {
        return unauthorizedResponse();
    }

    const username = decoded.slice(0, separatorIndex);
    const password = decoded.slice(separatorIndex + 1);

    if (username !== expectedUsername || password !== expectedPassword) {
        return unauthorizedResponse();
    }

    return null;
}

function getClientIp(request: NextRequest): string {
    const cfIp = request.headers.get('cf-connecting-ip');
    if (cfIp) return cfIp;

    const forwardedFor = request.headers.get('x-forwarded-for');
    if (forwardedFor) {
        return forwardedFor.split(',')[0]?.trim() || 'unknown';
    }

    return request.headers.get('x-real-ip') || 'unknown';
}

function pruneExpiredBuckets(now: number) {
    if (now - lastPruneAt < 60_000) return;

    for (const [key, entry] of rateLimitStore.entries()) {
        if (entry.resetAt <= now) {
            rateLimitStore.delete(key);
        }
    }

    lastPruneAt = now;
}

/** One address's count under one rule. A new one is stored only once something is counted. */
interface Bucket {
    key: string;
    rule: RateLimitRule;
    entry: RateLimitEntry;
}

function getBucket(rule: RateLimitRule, ip: string, now: number): Bucket {
    const key = `${rule.bucket}:${ip}`;
    const existing = rateLimitStore.get(key);
    const entry = existing && existing.resetAt > now
        ? existing
        : { count: 0, resetAt: now + rule.windowMs };
    return { key, rule, entry };
}

function isOverLimit({ rule, entry }: Bucket): boolean {
    return entry.count >= rule.limit;
}

function countRequest({ key, entry }: Bucket) {
    entry.count += 1;
    rateLimitStore.set(key, entry);
}

function rateLimitResponse({ rule, entry }: Bucket, now: number) {
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return NextResponse.json(
        { error: 'Too many requests. Please try again shortly.' },
        {
            status: 429,
            headers: {
                ...noStoreHeaders,
                'Retry-After': String(retryAfterSeconds),
                'X-RateLimit-Limit': String(rule.limit),
                'X-RateLimit-Remaining': '0',
                'X-RateLimit-Reset': String(Math.ceil(entry.resetAt / 1000)),
            },
        }
    );
}

function applyRateLimit(request: NextRequest, rules: RateLimitRule[]): NextResponse | null {
    if (rules.length === 0) return null;

    const now = Date.now();
    pruneExpiredBuckets(now);

    const ip = getClientIp(request);
    const buckets = rules.map((rule) => getBucket(rule, ip, now));

    const spent = buckets.find(isOverLimit);
    if (spent) return rateLimitResponse(spent, now);

    buckets.forEach(countRequest);

    return null;
}

function isAdminStatsPath(pathname: string): boolean {
    return pathname === '/admin/stats' || pathname.startsWith('/admin/stats/');
}

function getRateLimitRules(request: NextRequest): RateLimitRule[] {
    const { pathname, searchParams } = request.nextUrl;

    if (pathname === '/api/players/search') {
        // The search box waits only 150 ms after a keystroke, so typing at an ordinary pace can
        // send a search for nearly every letter: 30 a minute ran out within a few names (#309).
        return [{ bucket: 'players-search', limit: 90, windowMs: 60_000 }];
    }

    if (pathname.startsWith('/api/players/')) {
        if (searchParams.get('refresh') === '1') {
            return [
                { bucket: 'players-refresh-minute', limit: 10, windowMs: 60_000 },
                { bucket: 'players-refresh-hour', limit: 100, windowMs: 60 * 60_000 },
            ];
        }

        if (searchParams.get('part') === 'active' && searchParams.get('verify') === '1') {
            return [{ bucket: 'players-active-verify', limit: 45, windowMs: 60_000 }];
        }

        return [{ bucket: 'players-read', limit: 60, windowMs: 60_000 }];
    }

    if (pathname === '/api/leaderboard') {
        return [{ bucket: 'leaderboard', limit: 60, windowMs: 60_000 }];
    }

    if (pathname === '/api/active-sessions') {
        return [{ bucket: 'active-sessions', limit: 60, windowMs: 60_000 }];
    }

    if (pathname === '/api/status') {
        return [{ bucket: 'status', limit: 120, windowMs: 60_000 }];
    }

    // Reserved before any /api/gos10k route exists. More generous than the default below:
    // this is read-only SQLite over a frozen file, not a Bungie-backed endpoint.
    if (pathname.startsWith('/api/gos10k/')) {
        return [{ bucket: 'gos10k-api', limit: 120, windowMs: 60_000 }];
    }

    // Every other API route shares one allowance, so a new route is limited without being
    // listed here. The pages in the matcher have no rule: only the admin page limits anything,
    // its failed logins, before this runs.
    if (pathname.startsWith('/api/') && !UNLIMITED_API_PATHS.has(pathname)) {
        return [{ bucket: 'api-default', limit: 60, windowMs: 60_000 }];
    }

    return [];
}

export function middleware(request: NextRequest) {
    const { pathname } = request.nextUrl;

    if (isAdminStatsPath(pathname)) {
        const refusal = refuseAdminStats(request);
        if (refusal) return refusal;
    }

    const rateLimit = applyRateLimit(request, getRateLimitRules(request));
    if (rateLimit) return rateLimit;

    const response = NextResponse.next();

    // The Archive is frozen, so a stale response is the correct one. Set here rather
    // than in the route because a server component cannot set response headers, and
    // this keeps the one page whose caching rule is the opposite of every other page's
    // beside the rate limits it also needs. Cloudflare has the final say — verify
    // against cf-cache-status on prod (docs/decisions.md).
    if (pathname === '/gos10k' || pathname.startsWith('/gos10k/')) {
        response.headers.set('Cache-Control', archiveCacheControl());
    }

    return response;
}

export const config = {
    matcher: [
        '/admin/stats/:path*',
        // Every API route, so none can be left out of the rate limits by not being listed.
        '/api/:path*',
        // Matches the bare /gos10k too — `:path*` is zero-or-more, the same reason
        // '/admin/stats/:path*' above needs no separate entry for its own bare path.
        '/gos10k/:path*',
    ],
};
