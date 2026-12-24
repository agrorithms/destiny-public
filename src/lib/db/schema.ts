import Database from 'better-sqlite3';

export function initializeSchema(db: Database.Database): void {
    db.exec(`
    CREATE TABLE IF NOT EXISTS players (
      membership_id TEXT PRIMARY KEY,
      membership_type INTEGER NOT NULL,
      display_name TEXT,
      bungie_global_display_name TEXT,
      bungie_global_display_name_code INTEGER,
      last_crawled_at INTEGER DEFAULT 0,
      discovered_at INTEGER NOT NULL DEFAULT (unixepoch()),
      is_active INTEGER DEFAULT 1,
      priority INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS pgcrs (
      instance_id TEXT PRIMARY KEY,
      activity_hash INTEGER NOT NULL,
      raid_key TEXT,
      period INTEGER NOT NULL,
      starting_phase_index INTEGER DEFAULT 0,
      activity_was_started_from_beginning INTEGER DEFAULT 0,
      completed INTEGER DEFAULT 0,
      source TEXT DEFAULT 'unknown',
      player_count INTEGER DEFAULT 0,
      fetched_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS pgcr_players (
      instance_id TEXT NOT NULL,
      membership_id TEXT NOT NULL,
      membership_type INTEGER NOT NULL,
      display_name TEXT,
      bungie_global_display_name TEXT,
      character_class TEXT,
      light_level INTEGER,
      completed INTEGER DEFAULT 0,
      kills INTEGER DEFAULT 0,
      deaths INTEGER DEFAULT 0,
      assists INTEGER DEFAULT 0,
      time_played_seconds INTEGER DEFAULT 0,
      PRIMARY KEY (instance_id, membership_id),
      FOREIGN KEY (instance_id) REFERENCES pgcrs(instance_id)
    );

    CREATE TABLE IF NOT EXISTS active_sessions (
      membership_id TEXT NOT NULL,
      membership_type INTEGER NOT NULL,
      display_name TEXT,
      activity_hash INTEGER,
      activity_mode_hash INTEGER,
      activity_mode_type INTEGER,
      raid_key TEXT,
      started_at TEXT,
      party_members_json TEXT,
      player_count INTEGER DEFAULT 0,
      checked_at INTEGER NOT NULL DEFAULT (unixepoch()),
      PRIMARY KEY (membership_id)
    );

    CREATE TABLE IF NOT EXISTS crawler_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    -- idx_pgcrs_period retained: still serves cleanupOldPGCRs (period < ?) and MIN/MAX(period).
    CREATE INDEX IF NOT EXISTS idx_pgcrs_period ON pgcrs(period);
    CREATE INDEX IF NOT EXISTS idx_pgcrs_raid_key ON pgcrs(raid_key);
    CREATE INDEX IF NOT EXISTS idx_pgcr_players_membership ON pgcr_players(membership_id);
    CREATE INDEX IF NOT EXISTS idx_players_last_crawled ON players(last_crawled_at);
    CREATE INDEX IF NOT EXISTS idx_active_sessions_raid ON active_sessions(raid_key);
    CREATE INDEX IF NOT EXISTS idx_active_sessions_checked_at ON active_sessions(checked_at);

    CREATE TABLE IF NOT EXISTS session_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp INTEGER NOT NULL,
      total_fireteams INTEGER NOT NULL,
      total_players INTEGER NOT NULL,
      raid_breakdown_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_session_snapshots_timestamp ON session_snapshots(timestamp);

    CREATE TABLE IF NOT EXISTS crawl_queue (
      membership_id   TEXT PRIMARY KEY,
      membership_type INTEGER NOT NULL,
      display_name    TEXT,
      source          TEXT NOT NULL DEFAULT 'unknown',
      priority        INTEGER NOT NULL DEFAULT 0,
      enqueued_at     INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE INDEX IF NOT EXISTS idx_crawl_queue_drain ON crawl_queue(priority DESC, enqueued_at ASC);

    -- Poll requests for players with no Active Session row: the crawler gives each one a
    -- session check on its next active-session cycle (#9002). Ids only — a request carries
    -- nothing a browser saw (ADR 0010). A request for a player who already has a row is not
    -- queued here; it marks the row (active_sessions.reverify_requested_at) instead. Kept
    -- apart from crawl_queue: a different loop drains it at a different cost. Capped at
    -- ACTIVE_SESSION_POLL_REQUEST_QUEUE_MAX rows, so it needs no index.
    CREATE TABLE IF NOT EXISTS session_poll_requests (
      membership_id   TEXT PRIMARY KEY,
      membership_type INTEGER NOT NULL,
      requested_at    INTEGER NOT NULL DEFAULT (unixepoch())
    );
  `);

    // "Due for re-verify" marker (#9002): set when a poll request names a player who has a
    // row, so the next cycle re-verifies it ahead of other stale rows. Deliberately its own
    // column: checked_at drives the freshness window and the list's scan order (ADR 0001),
    // and a request is not an observation. NULL = not requested.
    try {
        db.prepare(`ALTER TABLE active_sessions ADD COLUMN reverify_requested_at INTEGER`).run();
    } catch {
        // Column already exists.
    }

    // Which kind of session-poll backoff next_session_eligible_at holds (#9002): 1 when the
    // last check found the player private, 0 when offline or online. A poll request may skip
    // an offline backoff but never a privacy one, and the two backoffs share one column.
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN session_privacy_backoff INTEGER NOT NULL DEFAULT 0`).run();
    } catch {
        // Column already exists.
    }

    // Migration guard for existing DBs created before "source" was added.
    try {
        db.prepare(`ALTER TABLE pgcrs ADD COLUMN source TEXT DEFAULT 'unknown'`).run();
    } catch {
        // Column already exists.
    }

    // Migration guards for active session mode metadata.
    try {
        db.prepare(`ALTER TABLE active_sessions ADD COLUMN activity_mode_hash INTEGER`).run();
    } catch {
        // Column already exists.
    }
    try {
        db.prepare(`ALTER TABLE active_sessions ADD COLUMN activity_mode_type INTEGER`).run();
    } catch {
        // Column already exists.
    }

    // Migration guards for character ID caching on the players table.
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN character_ids TEXT`).run();
    } catch {
        // Column already exists.
    }
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN character_ids_updated_at INTEGER DEFAULT 0`).run();
    } catch {
        // Column already exists.
    }

    // Migration guard for denormalized run end-time (ended_at = period + duration).
    // Nullable with no default; populated at insert for new rows (Phase 1 writer).
    try {
        db.prepare(`ALTER TABLE pgcrs ADD COLUMN ended_at INTEGER`).run();
    } catch {
        // Column already exists.
    }

    // Migration guard for denormalized last-seen time on players: the max
    // pgcrs.ended_at across PGCRs the player appears in. Maintained at insert
    // (insertFullPGCR), filled for a new player by upsertPlayer and bulkUpsertPlayers,
    // and backfilled once via scripts/backfill-last-seen.ts.
    // Lets the History Crawl's pick read players directly instead of
    // aggregating the full pgcr_players ⋈ pgcrs join every crawl cycle.
    // Nullable: NULL means no stored PGCR has set it, and the pick skips the player.
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN last_seen_at INTEGER`).run();
    } catch {
        // Column already exists.
    }

    // Migration guards for crawl scheduling, decoupled from the coverage
    // watermark (last_crawled_at, advanced only on a clean successful crawl):
    //   last_attempt_at      — bumped on EVERY crawl attempt; the pick orders by it,
    //                          so a failed crawl goes to the back of the line
    //                          instead of being re-picked every cycle.
    //   consecutive_failures — drives exponential backoff + auto-deactivation.
    //   next_eligible_at     — "snooze until"; the pick skips rows still backing off.
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN last_attempt_at INTEGER DEFAULT 0`).run();
        // Seed sane ordering for pre-existing rows (no-op for fresh DBs).
        db.prepare(`UPDATE players SET last_attempt_at = last_crawled_at WHERE last_attempt_at = 0`).run();
    } catch {
        // Column already exists.
    }
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN consecutive_failures INTEGER DEFAULT 0`).run();
    } catch {
        // Column already exists.
    }
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN next_eligible_at INTEGER`).run();
    } catch {
        // Column already exists.
    }

    // Migration guards for active-session poll scheduling, denormalized onto players
    // so the candidate selection (getPlayersForSessionPolling) can order/gate from a
    // single-table indexed scan instead of LEFT JOIN active_sessions + COALESCE sort.
    // Parallels the crawl-scheduling columns above:
    //   last_session_check_at      — bumped on EVERY session poll (online or offline).
    //   consecutive_offline_checks — drives exponential offline backoff; reset on online.
    //   next_session_eligible_at   — "snooze until"; candidate query skips backing-off rows.
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN last_session_check_at INTEGER DEFAULT 0`).run();
    } catch {
        // Column already exists.
    }
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN consecutive_offline_checks INTEGER DEFAULT 0`).run();
    } catch {
        // Column already exists.
    }
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN next_session_eligible_at INTEGER`).run();
    } catch {
        // Column already exists.
    }

    // Migration guards for difficulty tier and unique player count on pgcrs.
    // difficulty_tier: raw Bungie activityDifficultyTier integer. NULL for pre-migration rows.
    // unique_player_count: distinct membershipIds across PGCR entries, computed at insert time.
    try {
        db.prepare(`ALTER TABLE pgcrs ADD COLUMN difficulty_tier INTEGER`).run();
    } catch {
        // Column already exists.
    }
    try {
        db.prepare(`ALTER TABLE pgcrs ADD COLUMN unique_player_count INTEGER`).run();
    } catch {
        // Column already exists.
    }

    // Phase 3 indexes for the ended_at reader cutover. Created here (after the
    // ended_at column exists) so fresh/dev DBs get them automatically; on the
    // large prod DB they are pre-built in an ingestion-paused window via
    // scripts/create-phase3-indexes.ts, making these IF NOT EXISTS no-ops.
    // No partial predicates: idx_pgcrs_ended is shared by the leaderboard
    // (all-raids) and the crawler recency queries, which do NOT filter
    // completed/started at the outer level — a predicate would exclude them.
    db.exec(`
    CREATE INDEX IF NOT EXISTS idx_pgcrs_raid_ended ON pgcrs(raid_key, ended_at);
    CREATE INDEX IF NOT EXISTS idx_pgcrs_ended ON pgcrs(ended_at);
    CREATE INDEX IF NOT EXISTS idx_pgcr_players_instance_completed_member ON pgcr_players(instance_id, completed, membership_id);
    CREATE INDEX IF NOT EXISTS idx_pgcr_players_member_completed_instance ON pgcr_players(membership_id, completed, instance_id);
  `);

    // Covering index for the Raid Activity sweep (getRaidsInProgress, #195) and for raid
    // stats' scalar query and Full Clears scope (getRaidStats, #227). `ended_at > ?` leads
    // the range scan; `period` and `raid_key` after it let SQLite answer the sweep from the
    // index alone. `completed` and `activity_was_started_from_beginning` let the Full Clears
    // predicate filter on the index, not the table (the scope still reads the table for
    // `instance_id`, its join key), and keep #204's sweep, which reads both, on the index alone.
    //
    // #227 widened #195's (ended_at, period, raid_key), which is dropped here: it is a
    // prefix of this one. Built at open, not by a maintenance script: ~3.0 s cold (1.4 s
    // warm) and +3.8 MB on the 2026-11-05 backup, x86. The sweep's planner picks it with
    // no hint, under prod's sqlite_stat1 too (which has no row for it); getRaidStats has
    // to name it with INDEXED BY, because those stale statistics steer it to
    // idx_pgcrs_raid_ended. Measurements: ADR 0006's second 2026-11-07 amendment.
    db.exec(`
    DROP INDEX IF EXISTS idx_pgcrs_ended_period_raid;
    CREATE INDEX IF NOT EXISTS idx_pgcrs_ended_period_raid_clear
      ON pgcrs(ended_at, period, raid_key, completed, activity_was_started_from_beginning);
  `);

    // The History Crawl's pick (getRecentRaidersToCrawl) reads a last_seen_at range and sorts it by
    // last_attempt_at. Any index led by last_seen_at serves it at the same cost, and which one the
    // planner takes depends on its statistics: idx_players_session_poll below, or
    // idx_players_last_seen. idx_players_last_seen_attempt was never the one taken. Measured on a
    // prod-sized copy (x86): about 75 ms for a 48-hour range, about 115 ms for 100 hours.
    //
    // Two indexes are retired, and dropped here from a Tracker that still has them:
    // idx_players_last_attempt served only the old cold pick, and idx_players_priority a column
    // nothing ever wrote.
    db.exec(`
    CREATE INDEX IF NOT EXISTS idx_players_last_seen ON players(last_seen_at, last_crawled_at);
    CREATE INDEX IF NOT EXISTS idx_players_last_seen_attempt ON players(last_seen_at, last_attempt_at);
    DROP INDEX IF EXISTS idx_players_priority;
    DROP INDEX IF EXISTS idx_players_last_attempt;
  `);

    // The names the local player search reads, lowercased by every writer (search-names.ts, #309).
    // NULL until a player's names are next written or scripts/backfill-search-names.ts has run: no
    // fill here, because it takes half a minute or more and would hold up whichever process opened first.
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN search_name TEXT`).run();
    } catch {
        // Column already exists.
    }
    try {
        db.prepare(`ALTER TABLE players ADD COLUMN search_platform_name TEXT`).run();
    } catch {
        // Column already exists.
    }

    // The search picks its rows from these alone, which is why the first ends with the code: a
    // letter and one digit of a code (`s#9`) matches thousands of players, and reading each one's
    // row for the code took 300 ms on 1.5M players, against 9 ms. The second leaves out the players
    // whose Platform Name is the name in the first, most of them: their column is NULL, which no
    // search asks for.
    db.exec(`
    CREATE INDEX IF NOT EXISTS idx_players_search_name
      ON players(search_name, last_seen_at, bungie_global_display_name_code);
    CREATE INDEX IF NOT EXISTS idx_players_search_platform_name
      ON players(search_platform_name, last_seen_at)
      WHERE search_platform_name IS NOT NULL;
  `);

    // Index for active-session candidate selection: the recency-window scan orders by
    // last_seen_at DESC and gates on next_session_eligible_at (offline backoff). Trailing
    // next_session_eligible_at lets the planner walk last_seen_at order and stop at LIMIT.
    db.exec(`
    CREATE INDEX IF NOT EXISTS idx_players_session_poll ON players(last_seen_at, next_session_eligible_at);
  `);
}
