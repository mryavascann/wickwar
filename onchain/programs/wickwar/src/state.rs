use super::*;

/// After joining, both players have this long to press Ready.
pub const READY_SECONDS: i64 = 120;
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
    /// Bit 0: host ready, bit 1: guest ready. Kept last so earlier offsets stay put.
    pub ready: u8,
}
impl Room {
    pub fn set_quick_stakes(&mut self, stakes: [u64; 6]) -> Result<()> {
        let a = coins::checked_index(self.mint_a)?;
        let b = coins::checked_index(self.mint_b)?;
        require!(stakes[a] > 0 && stakes[b] > 0, MeasurementError::BadStake);
        for (coin, stake) in coins::COINS.iter().zip(stakes) {
            require!(
                stake == 0 || stake >= coin.min_stake,
                MeasurementError::BadStake
            );
        }
        // Waiting rooms have no opening prices. Preserve all 64 bits per stake.
        for (row, pair) in self.game.open.iter_mut().zip(stakes.chunks_exact(2)) {
            *row = [pair[0] as i64, pair[1] as i64];
        }
        Ok(())
    }

    pub fn join_stake(&self, mint: Pubkey) -> Result<u64> {
        require!(
            valid_pair(self.mint_a, mint),
            MeasurementError::InvalidMintPair
        );
        if self.game.open[..3]
            .iter()
            .flatten()
            .all(|&value| value == 0)
        {
            require_keys_eq!(self.mint_b, mint, MeasurementError::InvalidMintPair);
            coins::check_stakes(self.mint_a, mint, self.stake)?;
            return Ok(self.stake[1]);
        }
        let index = coins::checked_index(mint)?;
        let stake = self.game.open[index / 2][index % 2] as u64;
        require!(stake > 0, MeasurementError::BadStake);
        coins::check_stakes(self.mint_a, mint, [self.stake[0], stake])?;
        Ok(stake)
    }

    pub fn record_join(&mut self, mint: Pubkey, stake: u64) {
        self.mint_b = mint;
        self.stake[1] = stake;
        self.game.open = [[0; 2]; 4];
    }

    pub fn expire(&mut self, now: i64) -> Result<()> {
        require!(
            self.phase == JOINED && now >= self.created_at + 120,
            MeasurementError::BadPhase
        );
        self.invalidate(engine::TIMEOUT);
        Ok(())
    }

    pub fn can_start(&self, signer: Pubkey, now: i64) -> bool {
        self.phase == DELEGATED
            && now < self.created_at + READY_SECONDS
            && (self.authorized(0, signer) || self.authorized(1, signer))
    }

    /// Records the signer's seat as ready. True once both players are ready.
    pub fn mark_ready(&mut self, signer: Pubkey) -> bool {
        let seat = if self.authorized(0, signer) { 0 } else { 1 };
        self.ready |= 1 << seat;
        self.ready == 3
    }

    pub fn authorized(&self, seat: u8, key: Pubkey) -> bool {
        match seat {
            0 => key == self.a || key == self.session_a,
            1 => key == self.b || key == self.session_b,
            _ => false,
        }
    }
    pub fn day(&self) -> i64 {
        self.created_at.div_euclid(DAY)
    }
    pub fn week(&self) -> i64 {
        self.created_at.div_euclid(PERIOD)
    }
    /// Ends a room whose match never started once the Ready window is over.
    /// A lone Ready wins as in a normal match; otherwise both stakes return.
    pub fn close_unstarted(&mut self) {
        let result = match self.ready {
            1 => engine::A,
            2 => engine::B,
            _ => return self.invalidate(engine::TIMEOUT),
        };
        self.phase = engine::DONE;
        self.game.phase = self.phase;
        self.game.result = result;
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
    pub lock_time: i64,
    pub last_published: [i64; 2],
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
            lock_time: g.lock_time,
            last_published: g.last_published,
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
            lock_time: g.lock_time,
            last_published: g.last_published,
        }
    }
}

#[account]
#[derive(Default, InitSpace)]
pub struct Choice {
    pub player: Pubkey,
    pub seat: u8,
    pub pending: i8,
    pub locked: i8,
    pub burned: u8,
}
impl Choice {
    pub fn new(player: Pubkey, seat: u8) -> Self {
        let mut choice = Self {
            player,
            seat,
            ..Self::default()
        };
        choice.save(Default::default());
        choice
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
#[derive(Default, InitSpace)]
pub struct League {
    pub wins: [u64; 2],
    pub pot: [u64; 2],
    pub snapshot: bool,
}

#[account]
#[derive(Default, InitSpace)]
pub struct Player {
    pub wins: [u32; 2],
}
#[account]
#[derive(InitSpace)]
pub struct Pair {
    pub counted: bool,
}

const PERIOD: i64 = if cfg!(feature = "mainnet") {
    604800
} else {
    900
};
const DELAY: i64 = if cfg!(feature = "mainnet") { 3600 } else { 60 };
// A wallet pair counts once per day. On devnet a day equals one short period,
// so repeated test duels between the same two wallets still earn shares.
const DAY: i64 = if cfg!(feature = "mainnet") {
    86400
} else {
    PERIOD
};

pub fn claimable(week: i64, now: i64) -> bool {
    week >= 0
        && week
            .checked_add(1)
            .and_then(|v| v.checked_mul(PERIOD))
            .and_then(|v| v.checked_add(DELAY))
            .is_some_and(|start| now >= start)
}

impl Room {
    pub fn coins(&self) -> [Pubkey; 2] {
        ordered(self.mint_a, self.mint_b)
    }
    pub fn winner(&self) -> Pubkey {
        if self.game.result == engine::B {
            self.b
        } else {
            self.a
        }
    }
}

impl Player {
    pub fn credit(&mut self, index: usize) -> Result<()> {
        self.wins[index] = self.wins[index]
            .checked_add(1)
            .ok_or(MeasurementError::Unavailable)?;
        Ok(())
    }
}

impl League {
    pub fn record(&mut self, pair: &mut Pair, r: &Room) -> Result<Option<usize>> {
        if pair.counted || self.snapshot || r.game.count[0] == 0 {
            return Ok(None);
        }
        let mint = match r.game.result {
            engine::A => r.mint_a,
            engine::B => r.mint_b,
            _ => return Ok(None),
        };
        let i = usize::from(mint == r.coins()[1]);
        self.wins[i] = self.wins[i]
            .checked_add(1)
            .ok_or(MeasurementError::Unavailable)?;
        pair.counted = true;
        Ok(Some(i))
    }

    pub fn share(&mut self, wins: [u32; 2], balances: [u64; 2]) -> Result<[u64; 2]> {
        let top = self.wins[0].max(self.wins[1]);
        require!(top > 0, MeasurementError::Unavailable);
        let mut total = 0u128;
        let mut weight = 0u128;
        for (n, w) in self.wins.into_iter().zip(wins) {
            require!(u64::from(w) <= n, MeasurementError::Unavailable);
            if n == top {
                total += u128::from(n);
                weight += u128::from(w);
            }
        }
        // Freeze standings too: never recreate closed winner records after a claim.
        if !self.snapshot {
            self.pot = balances;
            self.snapshot = true;
        }
        Ok(self
            .pot
            .map(|amount| (u128::from(amount) * weight / total) as u64))
    }
}

#[event]
pub struct MatchSettled {
    pub room: Pubkey,
    pub a: Pubkey,
    pub b: Pubkey,
    pub mint_a: Pubkey,
    pub mint_b: Pubkey,
    pub result: u8,
    pub score: [u8; 2],
    pub stake: [u64; 2],
    pub fees: [u64; 2],
    pub week: i64,
}
