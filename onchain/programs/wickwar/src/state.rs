use super::*;
pub const WAITING: u8 = 10;
pub const JOINED: u8 = 11;
pub const DELEGATED: u8 = 12;

#[account]
#[derive(Default, InitSpace)]
pub struct Room {
    pub a: Pubkey,
    pub b: Pubkey,
    pub session_a: Pubkey,
    pub session_b: Pubkey,
    pub mint_a: Pubkey,
    pub mint_b: Pubkey,
    pub stake: [u64; 2],
    pub created_at: i64,
    pub phase: u8,
    pub crank: Pubkey,
    pub settled: bool,
    pub game: Board,
}
impl Room {
    pub fn can_start(&self, signer: Pubkey, now: i64) -> bool {
        self.phase == DELEGATED
            && now < self.created_at + 120
            && (self.authorized(0, signer) || self.authorized(1, signer))
    }

    pub fn authorized(&self, seat: u8, key: Pubkey) -> bool {
        match seat {
            0 => key == self.a || key == self.session_a,
            1 => key == self.b || key == self.session_b,
            _ => false,
        }
    }
    pub fn day(&self) -> i64 {
        self.created_at.div_euclid(86400)
    }
    pub fn week(&self) -> i64 {
        self.day().div_euclid(7)
    }
    pub fn invalidate(&mut self, reason: u8) {
        self.game.invalid_reason = reason;
        self.phase = engine::DONE;
        self.game.phase = self.phase;
        self.game.result = engine::INVALID;
    }
}
pub fn ordered(a: Pubkey, b: Pubkey) -> [Pubkey; 2] {
    [a.min(b), a.max(b)]
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace)]
pub struct Board {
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
    pub samples: [[i32; 40]; 4],
    pub lines: [[i8; 2]; 4],
    pub hits: [[bool; 2]; 4],
    pub winners: [u8; 4],
    pub invalid_reason: u8,
    pub tick_count: u16,
    pub fresh_bits: [u8; 45],
}
impl Default for Board {
    fn default() -> Self {
        engine::Game::default().into()
    }
}
impl From<engine::Game> for Board {
    fn from(g: engine::Game) -> Self {
        Self {
            phase: g.phase,
            round: g.round,
            result: g.result,
            start_slot: g.start_slot,
            start_time: g.start_time,
            last_slot: g.last_slot,
            last_time: g.last_time,
            score: g.score,
            sums: g.sums,
            open: g.open,
            high: g.high,
            low: g.low,
            count: g.count,
            stale: g.stale,
            samples: g.samples,
            lines: g.lines,
            hits: g.hits,
            winners: g.winners,
            invalid_reason: g.invalid_reason,
            tick_count: g.tick_count,
            fresh_bits: g.fresh_bits,
        }
    }
}
impl From<&Board> for engine::Game {
    fn from(g: &Board) -> Self {
        Self {
            phase: g.phase,
            round: g.round,
            result: g.result,
            start_slot: g.start_slot,
            start_time: g.start_time,
            last_slot: g.last_slot,
            last_time: g.last_time,
            score: g.score,
            sums: g.sums,
            open: g.open,
            high: g.high,
            low: g.low,
            count: g.count,
            stale: g.stale,
            samples: g.samples,
            lines: g.lines,
            hits: g.hits,
            winners: g.winners,
            invalid_reason: g.invalid_reason,
            tick_count: g.tick_count,
            fresh_bits: g.fresh_bits,
        }
    }
}

#[account]
#[derive(InitSpace)]
pub struct Choice {
    pub player: Pubkey,
    pub seat: u8,
    pub pending: i8,
    pub locked: i8,
    pub burned: u8,
}
impl Choice {
    pub fn init(&mut self, key: Pubkey, seat: u8) {
        self.player = key;
        self.seat = seat;
        self.save(Default::default());
    }
    pub fn load(&self) -> engine::ChoiceState {
        engine::ChoiceState {
            pending: self.pending,
            locked: self.locked,
            burned: self.burned,
        }
    }
    pub fn save(&mut self, c: engine::ChoiceState) {
        self.pending = c.pending;
        self.locked = c.locked;
        self.burned = c.burned;
    }
}
#[account]
#[derive(InitSpace)]
pub struct League {
    pub net: [i64; 2],
}
#[account]
#[derive(InitSpace)]
pub struct Pair {
    pub counted: bool,
}
