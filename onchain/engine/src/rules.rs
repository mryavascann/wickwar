use core::cmp::Ordering;

pub const UP: [i32; 3] = [138, 263, 443];
pub const DOWN: [i32; 3] = UP;
// Packed upper triangle in coin-index order. Each row supplies both directions.
// BONK/PENGU keeps its calibrated lines. Every other pair is that row scaled per line by the
// pair's touch-quantile ratio to BONK/PENGU over two pooled 90-minute TEE price windows (20 Dec 2026).
const PAIR_LINES: [[i32; 3]; 15] = [
    [138, 263, 443], // 0-1
    [135, 320, 573], // 0-2
    [137, 291, 547], // 0-3
    [228, 393, 653], // 0-4
    [143, 286, 523], // 0-5
    [114, 290, 523], // 1-2
    [115, 279, 535], // 1-3
    [197, 352, 606], // 1-4
    [122, 273, 506], // 1-5
    [49, 299, 669], // 2-3
    [235, 424, 705], // 2-4
    [98, 295, 639], // 2-5
    [215, 408, 721], // 3-4
    [99, 233, 502], // 3-5
    [225, 412, 707], // 4-5
];

pub fn pair_lines(i: usize, j: usize) -> [i32; 3] {
    let offset = i * (11 - i) / 2 + j - i - 1;
    PAIR_LINES[offset]
}

pub const A: u8 = 1;
pub const B: u8 = 2;
pub const DRAW: u8 = 3;
pub const INVALID: u8 = 4;
pub const NONE: i8 = 9;

/// Compute the signed delta before division so negative moves truncate toward zero too.
pub fn ppm([b0, p0]: [i64; 2], [b, p]: [i64; 2]) -> Option<i32> {
    if b.min(p).min(b0).min(p0) <= 0 {
        return None;
    }
    let current = i128::from(b) * i128::from(p0);
    let base = i128::from(b0) * i128::from(p);
    i32::try_from((current - base).checked_mul(1_000_000)? / base).ok()
}

/// The community fee rounds down; the winner receives every remaining base unit.
pub fn split(amount: u64) -> (u64, u64) {
    let fee = (u128::from(amount) * 3 / 100) as u64;
    (amount - fee, fee)
}

pub(crate) fn bit(d: i8) -> Option<u8> {
    if (-3..=3).contains(&d) {
        Some(1u8 << (d + 3))
    } else {
        None
    }
}

pub fn auto_line(burned: u8, own: u8, opponent: u8) -> Option<i8> {
    let factor = match own.cmp(&opponent) {
        Ordering::Less => 10,
        Ordering::Equal => 5,
        Ordering::Greater => 2,
    };
    (-3i8..=3)
        .filter(|&d| burned & (1 << (d + 3)) == 0)
        .max_by_key(|&d| {
            let n = d.unsigned_abs() as usize;
            let value = [10, 6, 4, 2][n] * (10 + factor * n);
            (value, d > 0, 3 - n)
        })
}

pub(crate) fn winner([a, b]: [u8; 2]) -> u8 {
    match a.cmp(&b) {
        Ordering::Greater => A,
        Ordering::Less => B,
        Ordering::Equal => 0,
    }
}

pub(crate) fn candle(
    lines: [i8; 2],
    high: i32,
    low: i32,
    up: [i32; 3],
    down: [i32; 3],
) -> ([bool; 2], u8) {
    let hits = lines.map(|d| match d {
        0 => true,
        1..=3 => high >= up[d as usize - 1],
        -3..=-1 => low.saturating_neg() >= down[(-d) as usize - 1],
        _ => false,
    });
    // A hit at zero must beat a miss.
    let weight = core::array::from_fn(|i| {
        if hits[i] {
            lines[i].unsigned_abs() + 1
        } else {
            0
        }
    });
    (hits, winner(weight))
}

#[test]
fn asymmetric_thresholds_are_directional() {
    let up = [20, 81, 300];
    let down = [30, 401, 500];
    assert_eq!(candle([-1, 1], 18, -30, up, down), ([true, false], A));
    assert_eq!(candle([-2, 3], 300, -400, up, down), ([false, true], B));
    assert_eq!(candle([2, 0], 81, 0, up, down), ([true, true], A));
}
