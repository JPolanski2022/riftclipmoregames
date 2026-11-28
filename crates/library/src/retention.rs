//! Chooses which full-match recordings to delete. Clips are never touched.

#[derive(Debug, Clone, PartialEq)]
pub struct Recording {
    pub match_id: i64,
    /// Unix seconds.
    pub started_at: i64,
    pub bytes: u64,
}

/// Which full recordings to keep. A limit of 0 disables that rule.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Policy {
    /// Keep the recordings of only this many most recent matches.
    pub keep_recent: u32,
    pub max_age_days: u32,
    pub max_total_bytes: u64,
}

/// Returns the match ids whose recordings should be deleted: everything but
/// the `keep_recent` newest, then anything older than `max_age_days`, then the
/// oldest remaining ones until the total is at most `max_total_bytes`.
pub fn plan(recordings: &[Recording], now: i64, policy: &Policy) -> Vec<i64> {
    let Policy { keep_recent, max_age_days, max_total_bytes } = *policy;
    let mut sorted: Vec<&Recording> = recordings.iter().collect();
    sorted.sort_by_key(|r| (r.started_at, r.match_id)); // oldest first
    let beyond_recent = if keep_recent > 0 { sorted.len().saturating_sub(keep_recent as usize) } else { 0 };

    let cutoff = now - max_age_days as i64 * 86_400;
    let mut delete = Vec::new();
    let mut kept: Vec<&Recording> = Vec::new();
    for (i, r) in sorted.into_iter().enumerate() {
        if i < beyond_recent || (max_age_days > 0 && r.started_at < cutoff) {
            delete.push(r.match_id);
        } else {
            kept.push(r);
        }
    }

    if max_total_bytes > 0 {
        let mut total: u64 = kept.iter().map(|r| r.bytes).sum();
        for r in kept {
            if total <= max_total_bytes {
                break;
            }
            delete.push(r.match_id);
            total -= r.bytes;
        }
    }
    delete
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 86_400;
    const GB: u64 = 1 << 30;

    fn rec(id: i64, age_days: i64, gb: u64) -> Recording {
        Recording { match_id: id, started_at: 1_000 * DAY - age_days * DAY, bytes: gb * GB }
    }

    #[test]
    fn deletes_by_age() {
        let r = [rec(1, 20, 4), rec(2, 15, 4), rec(3, 2, 4)];
        assert_eq!(plan(&r, 1_000 * DAY, &p(0, 14, 0)), vec![1, 2]);
        assert!(plan(&r, 1_000 * DAY, &p(0, 0, 0)).is_empty());
    }

    fn p(keep_recent: u32, max_age_days: u32, max_total_bytes: u64) -> Policy {
        Policy { keep_recent, max_age_days, max_total_bytes }
    }

    #[test]
    fn keeps_only_the_most_recent() {
        let r = [rec(5, 1, 4), rec(1, 9, 4), rec(4, 2, 4), rec(2, 8, 4), rec(3, 3, 4)];
        assert_eq!(plan(&r, 1_000 * DAY, &p(3, 0, 0)), vec![1, 2]);
        assert_eq!(plan(&r, 1_000 * DAY, &p(1, 0, 0)), vec![1, 2, 3, 4]);
        assert!(plan(&r, 1_000 * DAY, &p(5, 0, 0)).is_empty());
        assert!(plan(&r, 1_000 * DAY, &p(0, 0, 0)).is_empty()); // 0 keeps all
        // Other limits still apply to the recent ones.
        assert_eq!(plan(&r, 1_000 * DAY, &p(3, 0, 4 * GB)), vec![1, 2, 3, 4]);
    }

    #[test]
    fn deletes_oldest_until_under_cap() {
        let r = [rec(3, 1, 5), rec(1, 3, 5), rec(2, 2, 5)];
        assert_eq!(plan(&r, 1_000 * DAY, &p(0, 0, 10 * GB)), vec![1]);
        assert_eq!(plan(&r, 1_000 * DAY, &p(0, 0, 4 * GB)), vec![1, 2, 3]);
        assert!(plan(&r, 1_000 * DAY, &p(0, 0, 15 * GB)).is_empty());
    }

    #[test]
    fn age_and_cap_combine() {
        let r = [rec(1, 30, 5), rec(2, 3, 5), rec(3, 2, 5), rec(4, 1, 5)];
        // #1 goes by age; the remaining 15 GB exceed the 10 GB cap, so #2 goes too.
        assert_eq!(plan(&r, 1_000 * DAY, &p(0, 14, 10 * GB)), vec![1, 2]);
    }
}
