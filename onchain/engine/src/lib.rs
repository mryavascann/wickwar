#![no_std]
pub mod rules;
pub use rules::*;

pub const SELECT: u8 = 1;
pub const CANDLE: u8 = 2;
pub const DONE: u8 = 3;
pub const OPENING: u8 = 4;
pub const OPEN_GRACE_SECONDS: i64 = 3;
pub const NO_OPEN: u8 = 1;
pub const LOCK_FAILED: u8 = 2;
pub const TICK_GAP: u8 = 3;
pub const TOO_STALE: u8 = 4;
pub const BAD_PPM: u8 = 5;
pub const LIMIT_EXCEEDED: u8 = 6;
pub const TIMEOUT: u8 = 7;
pub const INTERVAL_SLOTS: u64 = 50;
pub const SELECT_SLOTS: u64 = 800;
pub const SELECT_SECONDS: i64 = 8;
/// Before round one both players see the fighters and a countdown.
pub const INTRO_SLOTS: u64 = 300;
pub const INTRO_SECONDS: i64 = 3;
/// After each candle the reveal clip plays before the next selection opens.
pub const REVEAL_SLOTS: u64 = 600;
pub const REVEAL_SECONDS: i64 = 6;
pub const CANDLE_SLOTS: u64 = 2000;
pub const SAMPLES: usize = 40;
pub const MAX_GAP_SECONDS: i64 = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChoiceState {
    pub pending: i8,
    pub locked: i8,
    pub burned: u8,
}

impl Default for ChoiceState {
    fn default() -> Self {
        Self {
            pending: NONE,
            locked: NONE,
            burned: 0,
        }
    }
}

impl ChoiceState {
    fn available(&self, d: i8) -> bool {
        bit(d).is_some_and(|mask| self.burned & mask == 0)
    }
    fn lock(&mut self, own: u8, opponent: u8) -> Option<()> {
        let line = if self.pending == NONE {
            auto_line(self.burned, own, opponent)?
        } else {
            self.pending
        };
        if !self.available(line) {
            return None;
        }
        self.burned |= bit(line)?;
        self.locked = line;
        self.pending = NONE;
        Some(())
    }
}

#[derive(Clone, Copy, Debug)]
pub struct OraclePair {
    pub prices: [i64; 2],
    pub published: [i64; 2],
}

#[derive(Clone, Copy, Debug)]
pub struct Game {
    pub phase: u8,
    pub round: u8,
    pub result: u8,
    pub start_slot: u64,
    pub start_time: i64,
    pub last_slot: u64,
    pub last_time: i64,
    pub score: [u8; 2],
    pub sums: [u8; 2],
    pub open: [[i64; 2]; 4],
    pub high: [i32; 4],
    pub low: [i32; 4],
    pub count: [u8; 4],
    pub stale: [u8; 4],
    pub samples: [[i32; SAMPLES]; 4],
    pub lines: [[i8; 2]; 4],
    pub hits: [[bool; 2]; 4],
    pub winners: [u8; 4],
    pub invalid_reason: u8,
    pub tick_count: u16,
    pub fresh_bits: [u8; 45],
    pub lock_time: i64,
    pub last_published: [i64; 2],
}

impl Default for Game {
    fn default() -> Self {
        Self {
            phase: 0,
            round: 0,
            result: 0,
            start_slot: 0,
            start_time: 0,
            last_slot: 0,
            last_time: 0,
            score: [0; 2],
            sums: [0; 2],
            open: [[0; 2]; 4],
            high: [0; 4],
            low: [0; 4],
            count: [0; 4],
            stale: [0; 4],
            samples: [[0; SAMPLES]; 4],
            lines: [[NONE; 2]; 4],
            hits: [[false; 2]; 4],
            winners: [0; 4],
            invalid_reason: 0,
            tick_count: 0,
            fresh_bits: [0; 45],
            lock_time: 0,
            last_published: [0; 2],
        }
    }
}

impl Game {
    pub fn start(slot: u64, time: i64) -> Self {
        Self {
            phase: SELECT,
            start_slot: slot,
            start_time: time,
            last_slot: slot,
            last_time: time,
            ..Self::default()
        }
    }

    /// Starts a match whose first selection opens after the intro.
    pub fn begin(slot: u64, time: i64) -> Self {
        Self {
            start_slot: slot + INTRO_SLOTS,
            start_time: time + INTRO_SECONDS,
            ..Self::start(slot, time)
        }
    }

    fn expired(&self, slot: u64, time: i64) -> bool {
        slot.saturating_sub(self.start_slot) >= SELECT_SLOTS
            && time.saturating_sub(self.start_time) >= SELECT_SECONDS
    }

    pub fn choose(&self, choice: &mut ChoiceState, line: i8, slot: u64, time: i64) -> bool {
        if self.phase != SELECT
            || self.expired(slot, time)
            || !choice.available(line)
            || slot < self.start_slot
            || time < self.start_time
        {
            return false;
        }
        choice.pending = line;
        true
    }

    fn invalidate(&mut self, reason: u8) -> bool {
        self.invalid_reason = reason;
        self.phase = DONE;
        self.result = INVALID;
        true
    }

    /// Live feeds must pass age and skew validation before entering the engine.
    pub fn tick_oracle(
        &mut self,
        choices: &mut [ChoiceState; 2],
        slot: u64,
        time: i64,
        pair: Option<OraclePair>,
        lines: [i32; 3],
    ) -> bool {
        let pair = pair.filter(|p| {
            p.published[0] >= self.last_published[0] && p.published[1] >= self.last_published[1]
        });
        let prices = pair.filter(|p| match self.phase {
            // Future publications are invalid, so the locking tick cannot open.
            SELECT => !self.expired(slot, time),
            OPENING => p.published.iter().all(|&t| t > self.lock_time),
            _ => true,
        });
        if !self.tick_with_thresholds(choices, slot, time, prices.map(|p| p.prices), lines, lines) {
            return false;
        }
        if let Some(p) = prices {
            self.last_published = p.published;
        }
        true
    }

    /// Replay prevalidated prices. None denotes a failed oracle validation.
    pub fn tick(
        &mut self,
        choices: &mut [ChoiceState; 2],
        slot: u64,
        time: i64,
        prices: Option<[i64; 2]>,
    ) -> bool {
        self.tick_with_thresholds(choices, slot, time, prices, UP, DOWN)
    }

    pub fn tick_with_thresholds(
        &mut self,
        choices: &mut [ChoiceState; 2],
        slot: u64,
        time: i64,
        prices: Option<[i64; 2]>,
        up: [i32; 3],
        down: [i32; 3],
    ) -> bool {
        if !matches!(self.phase, SELECT | OPENING | CANDLE)
            || slot <= self.last_slot
            || time < self.last_time
        {
            return false;
        }
        let idx = self.round as usize;
        if idx >= 4 {
            return self.invalidate(LIMIT_EXCEEDED);
        }
        // One bit per accepted Hydra tick, in schedule order (up to 360).
        let tick = self.tick_count as usize;
        if tick < self.fresh_bits.len() * 8 {
            if prices.is_some() {
                self.fresh_bits[tick / 8] |= 1 << (tick % 8);
            }
            self.tick_count += 1;
        }
        let gap = time.saturating_sub(self.last_time);
        self.last_slot = slot;
        self.last_time = time;
        if self.phase == SELECT {
            if !self.expired(slot, time) {
                return true;
            }
            for (i, c) in choices.iter_mut().enumerate() {
                if c.lock(self.score[i], self.score[1 - i]).is_none() {
                    return self.invalidate(LOCK_FAILED);
                }
            }
            self.lock_time = time;
            self.phase = OPENING;
        }
        if self.phase == OPENING {
            let elapsed = time.saturating_sub(self.start_time);
            let deadline = SELECT_SECONDS + OPEN_GRACE_SECONDS;
            if elapsed > deadline {
                return self.invalidate(NO_OPEN);
            }
            let Some(open) = prices.filter(|p| p[0] > 0 && p[1] > 0) else {
                if elapsed == deadline {
                    return self.invalidate(NO_OPEN);
                }
                return true;
            };
            self.open[idx] = open;
            self.phase = CANDLE;
            self.start_slot = slot;
            self.start_time = time;
            return true;
        }

        let n = self.count[idx] as usize;
        if gap > MAX_GAP_SECONDS {
            return self.invalidate(TICK_GAP);
        }
        if n >= SAMPLES {
            return self.invalidate(LIMIT_EXCEEDED);
        }
        let value = match prices {
            Some(p) => match ppm(self.open[idx], p) {
                Some(v) => v,
                None => return self.invalidate(BAD_PPM),
            },
            None => {
                // Keep chart time aligned without introducing a new extreme.
                self.stale[idx] += 1;
                if n == 0 {
                    0
                } else {
                    self.samples[idx][n - 1]
                }
            }
        };
        self.samples[idx][n] = value;
        self.count[idx] += 1;
        self.high[idx] = self.high[idx].max(value);
        self.low[idx] = self.low[idx].min(value);
        if n + 1 == SAMPLES || slot.saturating_sub(self.start_slot) >= CANDLE_SLOTS {
            if self.stale[idx] * 4 > self.count[idx] {
                return self.invalidate(TOO_STALE);
            }
            self.reveal(choices, idx, up, down);
        }
        true
    }

    fn reveal(&mut self, choices: &mut [ChoiceState; 2], idx: usize, up: [i32; 3], down: [i32; 3]) {
        let lines = [choices[0].locked, choices[1].locked];
        let (hits, point) = candle(lines, self.high[idx], self.low[idx], up, down);
        self.lines[idx] = lines;
        self.hits[idx] = hits;
        self.winners[idx] = point;
        for i in 0..2 {
            if hits[i] {
                self.sums[i] += lines[i].unsigned_abs();
            }
            choices[i].locked = NONE;
        }
        if point != 0 {
            self.score[(point - 1) as usize] += 1;
        }
        let lead = winner(self.score);
        if idx == 3 || (idx == 2 && lead != 0) {
            self.phase = DONE;
            self.result = if lead != 0 {
                lead
            } else {
                match winner(self.sums) {
                    0 => DRAW,
                    w => w,
                }
            };
        } else {
            self.round += 1;
            self.phase = SELECT;
            self.start_slot = self.last_slot + REVEAL_SLOTS;
            self.start_time = self.last_time + REVEAL_SECONDS;
        }
    }
}
