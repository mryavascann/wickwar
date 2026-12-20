use anchor_lang::prelude::*;
use anchor_lang::solana_program::sysvar::SysvarId;
use ephemeral_rollups_sdk::{
    anchor::ephemeral,
    consts::{EPHEMERAL_VAULT_ID, MAGIC_CONTEXT_ID, MAGIC_PROGRAM_ID},
    crank::hydra::{
        ephemeral as hydra_cpi, find_ephemeral_crank_pda, require_hydra_crank, CreateArgs,
    },
    ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder},
    ephemeral_accounts::rent as ephemeral_rent,
};
use hydra_api::{
    instruction::{SchedMeta, ScheduledIx},
    state::{crank_account_size, region_len_for},
};
use wickwar_engine as engine;
mod coins;
// The devnet faucet is compiled out of the mainnet program.
#[cfg(not(feature = "mainnet"))]
mod drip;
mod funds;
mod oracle;
mod per;
mod state;
#[cfg(not(feature = "mainnet"))]
use drip::*;
use funds::*;
use per::*;
use state::*;
#[cfg(test)]
mod tests;

declare_id!("B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ");
const FEE_VAULT: Pubkey = pubkey!("EUJssY6kG5fb35s9Lc6jyh6joRPo2e2MhJqoKCqcTt5b");
const SEED: [u8; 32] = [0; 32];
// Half the undelegation fee for the room.
const HOST_SHARE: u64 = 1_500_000;

#[ephemeral]
#[program]
pub mod wickwar {
    use super::*;
    #[cfg(not(feature = "mainnet"))]
    pub fn init_test_mints(ctx: Context<InitTestMints>) -> Result<()> {
        drip::initialize(ctx.accounts)
    }
    #[cfg(not(feature = "mainnet"))]
    pub fn init_test_mint(ctx: Context<InitTestMint>, index: u8) -> Result<()> {
        drip::initialize_one(ctx.accounts, index)
    }
    #[cfg(not(feature = "mainnet"))]
    pub fn faucet(ctx: Context<Faucet>, index: u8) -> Result<()> {
        drip::issue(ctx.accounts, index, ctx.bumps.mint)
    }
    pub fn create_room(ctx: Context<CreateRoom>, stake: [u64; 2], session: Pubkey) -> Result<()> {
        funds::create(ctx.accounts, stake, session)
    }
    pub fn create_quick(
        ctx: Context<CreateQuick>,
        stakes: [u64; 6],
        session: Pubkey,
    ) -> Result<()> {
        funds::create_quick(ctx.accounts, stakes, session)
    }
    pub fn join_room(ctx: Context<JoinRoom>, session: Pubkey) -> Result<()> {
        funds::join(ctx.accounts, session)
    }
    pub fn cancel_room(ctx: Context<CancelRoom>) -> Result<()> {
        funds::cancel(ctx.accounts, ctx.bumps.room)
    }
    pub fn delegate_match(ctx: Context<DelegateMatch>) -> Result<()> {
        per::delegate(ctx)
    }
    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        funds::settle_once(ctx.accounts, ctx.bumps.room, ctx.bumps.player)
    }
    pub fn claim(ctx: Context<Claim>, week: i64) -> Result<()> {
        funds::payout(ctx.accounts, week, [ctx.bumps.pool_lo, ctx.bumps.pool_hi])
    }
    pub fn expire(ctx: Context<Expire>) -> Result<()> {
        ctx.accounts.room.expire(Clock::get()?.unix_timestamp)
    }
    /// Records a player's Ready. It touches only the room: the private
    /// rollup refuses transactions that list the not yet created crank as
    /// writable, so the first player cannot use start_match.
    pub fn get_ready(ctx: Context<GetReady>) -> Result<()> {
        let c = ctx.accounts;
        let r = &mut c.room;
        require!(
            r.can_start(c.signer.key(), Clock::get()?.unix_timestamp),
            MeasurementError::BadPhase
        );
        r.mark_ready(c.signer.key());
        Ok(())
    }
    /// Sent by the second player to press Ready, or by either client once
    /// both are ready.
    pub fn start_match(ctx: Context<StartMatch>) -> Result<()> {
        let c = ctx.accounts;
        let clock = Clock::get()?;
        let r = &mut c.room;
        require!(
            r.can_start(c.payer.key(), clock.unix_timestamp),
            MeasurementError::BadPhase
        );
        require!(r.mark_ready(c.payer.key()), MeasurementError::BadPhase);
        let (expected, _) = find_ephemeral_crank_pda(&r.key().to_bytes(), &SEED);
        require_keys_eq!(c.crank.key(), Pubkey::new_from_array(expected.to_bytes()));
        per::init_choices(
            r,
            ctx.bumps.room,
            &c.choice_a.to_account_info(),
            &c.choice_b.to_account_info(),
            &c.permission_a.to_account_info(),
            &c.permission_b.to_account_info(),
            &c.vault.to_account_info(),
            &c.magic_program.to_account_info(),
            &c.permission_program.to_account_info(),
        )?;
        let pair = coins::pair_for(r.mint_a, r.mint_b).ok_or(MeasurementError::InvalidMintPair)?;
        let (metas, data) = scheduled_tick(r.key(), c.crank.key(), coins::feeds(pair));
        hydra_cpi::create(
            &r.to_account_info(),
            &c.crank.to_account_info(),
            &c.vault.to_account_info(),
            &c.magic_program.to_account_info(),
            &CreateArgs {
                seed: SEED,
                authority: r.key().to_bytes(),
                start_slot: clock.slot + engine::INTERVAL_SLOTS,
                interval_slots: engine::INTERVAL_SLOTS,
                remaining: 360,
                priority_tip: 0,
                cu_limit: 600_000,
                scheduled: &[ScheduledIx {
                    program_id: crate::ID.to_bytes(),
                    metas: &metas,
                    data: &data,
                }],
            },
            &[&[
                b"room",
                r.a.as_ref(),
                r.session_a.as_ref(),
                &[ctx.bumps.room],
            ]],
        )?;
        r.crank = c.crank.key();
        r.phase = engine::SELECT;
        r.game = engine::Game::begin(clock.slot, clock.unix_timestamp).into();
        Ok(())
    }
    pub fn choose(ctx: Context<Choose>, line: i8) -> Result<()> {
        let c = ctx.accounts;
        let clock = Clock::get()?;
        let mut s = c.choice.load();
        require!(
            c.room.phase == engine::SELECT && c.room.authorized(c.choice.seat, c.signer.key()),
            MeasurementError::BadSigner
        );
        require!(
            engine::Game::from(&c.room.game).choose(&mut s, line, clock.slot, clock.unix_timestamp),
            MeasurementError::Unavailable
        );
        c.choice.save(s);
        Ok(())
    }
    pub fn tick<'info>(ctx: Context<'info, Tick<'info>>) -> Result<()> {
        let c = ctx.accounts;
        let r = &mut c.room;
        require_hydra_crank(&c.instructions_sysvar.to_account_info(), &r.crank, 0)?;
        // Save the result one tick before the CPIs. A failed return can then
        // be retried with a wallet without rolling back the winning candle.
        if r.phase == engine::DONE {
            return finalize(
                r,
                &c.choice_a,
                &c.choice_b,
                &c.crank,
                &c.vault,
                &c.magic_context,
                &c.magic_program,
                [&c.permission_a, &c.permission_b],
                &c.permission_program,
                ctx.bumps.room,
                None,
                Some(c.magic_fee_vault.to_account_info()),
            );
        }
        let now = Clock::get()?;
        // Only deserialize on live ticks. Anchor must not write to closed PDAs on exit.
        let mut a = Account::<Choice>::try_from(&c.choice_a)?;
        let mut b = Account::<Choice>::try_from(&c.choice_b)?;
        let mut seats = [a.load(), b.load()];
        if advance_tick(
            r,
            &mut seats,
            &now,
            [&c.feed_a.to_account_info(), &c.feed_b.to_account_info()],
        )? {
            a.save(seats[0]);
            a.exit(&crate::ID)?;
            b.save(seats[1]);
            b.exit(&crate::ID)?;
        }
        Ok(())
    }
    pub fn finish(ctx: Context<Finish>) -> Result<()> {
        let c = ctx.accounts;
        let r = &mut c.room;
        let now = Clock::get()?.unix_timestamp;
        if r.phase != engine::DONE {
            require!(
                (r.phase == DELEGATED && now >= r.created_at + crate::state::READY_SECONDS)
                    || (matches!(r.phase, engine::SELECT | engine::OPENING | engine::CANDLE)
                        && now > r.game.last_time + 15),
                MeasurementError::BadPhase
            );
            if r.phase == DELEGATED {
                r.close_unstarted();
            } else {
                r.invalidate(engine::TIMEOUT);
            }
        }
        require!(!r.settled, MeasurementError::BadPhase);
        finalize(
            r,
            &c.choice_a,
            &c.choice_b,
            &c.crank,
            &c.vault,
            &c.magic_context,
            &c.magic_program,
            [&c.permission_a, &c.permission_b],
            &c.permission_program,
            ctx.bumps.room,
            // The room pays for the commit, as in tick: the payer is not
            // delegated and the rollup refuses changes to it.
            None,
            Some(c.magic_fee_vault.to_account_info()),
        )
    }
}

#[allow(clippy::too_many_arguments)]
fn finalize<'i>(
    r: &mut Account<'i, Room>,
    a: &AccountInfo<'i>,
    b: &AccountInfo<'i>,
    crank: &AccountInfo<'i>,
    vault: &AccountInfo<'i>,
    context: &AccountInfo<'i>,
    magic: &AccountInfo<'i>,
    permissions: [&AccountInfo<'i>; 2],
    acl: &AccountInfo<'i>,
    bump: u8,
    payer: Option<AccountInfo<'i>>,
    fee: Option<AccountInfo<'i>>,
) -> Result<()> {
    let room = r.to_account_info();
    let owner = r.a;
    let session = r.session_a;
    let seeds: &[&[&[u8]]] = &[&[b"room", owner.as_ref(), session.as_ref(), &[bump]]];
    if r.crank != Pubkey::default() {
        require_keys_eq!(crank.key(), r.crank);
        if !crank.data_is_empty() {
            hydra_cpi::cancel(&room, crank, &room, vault, magic, seeds)?;
        }
        per::close_choices(
            &room,
            seeds[0],
            [a.to_account_info(), b.to_account_info()],
            permissions,
            vault,
            magic,
            acl,
        )?;
        r.crank = Pubkey::default();
    }
    r.exit(&crate::ID)?;
    let mut builder = MagicIntentBundleBuilder::new(
        payer.unwrap_or_else(|| room.clone()),
        context.clone(),
        magic.clone(),
    );
    if let Some(v) = fee {
        builder = builder.magic_fee_vault(v);
    }
    builder
        .commit_and_undelegate(&[room])
        .build_and_invoke_signed(seeds)?;
    Ok(())
}

fn advance_tick(
    room: &mut Room,
    seats: &mut [engine::ChoiceState; 2],
    now: &Clock,
    [feed_a, feed_b]: [&AccountInfo; 2],
) -> Result<bool> {
    let pair =
        coins::pair_for(room.mint_a, room.mint_b).ok_or(MeasurementError::InvalidMintPair)?;
    let [expected_a, expected_b] = coins::feeds(pair);
    require_keys_eq!(*feed_a.key, expected_a, MeasurementError::InvalidFeed);
    require_keys_eq!(*feed_b.key, expected_b, MeasurementError::InvalidFeed);
    let prices = oracle::read_pair(
        now.unix_timestamp,
        [feed_a, feed_b],
        [expected_a, expected_b],
    );
    let lines = engine::pair_lines(pair[0], pair[1]);
    let mut game = engine::Game::from(&room.game);
    if !game.tick_oracle(seats, now.slot, now.unix_timestamp, prices, lines) {
        return Ok(false);
    }
    room.phase = game.phase;
    room.game = game.into();
    Ok(true)
}

fn scheduled_tick(
    room: Pubkey,
    crank: Pubkey,
    [feed_a, feed_b]: [Pubkey; 2],
) -> ([SchedMeta; 15], Vec<u8>) {
    let choice =
        |i: u8| Pubkey::find_program_address(&[b"choice", room.as_ref(), &[i]], &crate::ID).0;
    let w = |k: Pubkey| SchedMeta::writable(k.to_bytes());
    let ro = |k: Pubkey| SchedMeta::readonly(k.to_bytes());
    (
        [
            w(room),
            w(choice(0)),
            w(choice(1)),
            ro(Instructions::id()),
            ro(feed_a),
            ro(feed_b),
            // Cancel needs this account. Match Trigger's writable privilege.
            w(crank),
            w(EPHEMERAL_VAULT_ID),
            ro(MAGIC_PROGRAM_ID),
            ro(hydra_api::ephemeral::ID),
            w(MAGIC_CONTEXT_ID),
            w(FEE_VAULT),
            w(per::permission_address(choice(0))),
            w(per::permission_address(choice(1))),
            ro(per::ACL_ID),
        ],
        anchor_lang::InstructionData::data(&crate::instruction::Tick {}),
    )
}

#[derive(Accounts)]
pub struct StartMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut,seeds=[b"room",room.a.as_ref(),room.session_a.as_ref()],bump)]
    pub room: Box<Account<'info, Room>>,
    /// CHECK: Fixed PDA. Created at start and closed at finish, absent before start.
    #[account(mut,seeds=[b"choice",room.key().as_ref(),&[0]],bump)]
    pub choice_a: UncheckedAccount<'info>,
    /// CHECK: Fixed PDA for the other seat, with the same lifetime.
    #[account(mut,seeds=[b"choice",room.key().as_ref(),&[1]],bump)]
    pub choice_b: UncheckedAccount<'info>,
    /// CHECK: PDA checked by the instruction handler.
    #[account(mut)]
    pub crank: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(mut,address=EPHEMERAL_VAULT_ID)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=hydra_api::ephemeral::ID)]
    pub hydra_program: UncheckedAccount<'info>,
    /// CHECK: PDA checked by the instruction handler.
    #[account(mut)]
    pub permission_a: UncheckedAccount<'info>,
    /// CHECK: PDA checked by the instruction handler.
    #[account(mut)]
    pub permission_b: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=per::ACL_ID)]
    pub permission_program: UncheckedAccount<'info>,
}
#[derive(Accounts)]
pub struct GetReady<'info> {
    pub signer: Signer<'info>,
    #[account(mut,seeds=[b"room",room.a.as_ref(),room.session_a.as_ref()],bump)]
    pub room: Box<Account<'info, Room>>,
}
#[derive(Accounts)]
pub struct Choose<'info> {
    pub signer: Signer<'info>,
    pub room: Box<Account<'info, Room>>,
    #[account(mut,seeds=[b"choice",room.key().as_ref(),&[choice.seat]],bump)]
    pub choice: Account<'info, Choice>,
}
#[derive(Accounts)]
pub struct Tick<'info> {
    #[account(mut,seeds=[b"room",room.a.as_ref(),room.session_a.as_ref()],bump)]
    pub room: Box<Account<'info, Room>>,
    /// CHECK: Fixed PDA. Created at start and closed at finish, absent before start.
    #[account(mut,seeds=[b"choice",room.key().as_ref(),&[0]],bump)]
    pub choice_a: UncheckedAccount<'info>,
    /// CHECK: Fixed PDA for the other seat, with the same lifetime.
    #[account(mut,seeds=[b"choice",room.key().as_ref(),&[1]],bump)]
    pub choice_b: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=Instructions::id())]
    pub instructions_sysvar: UncheckedAccount<'info>,
    /// CHECK: Validated against the lower-index coin and oracle program in advance_tick.
    pub feed_a: UncheckedAccount<'info>,
    /// CHECK: Validated against the higher-index coin and oracle program in advance_tick.
    pub feed_b: UncheckedAccount<'info>,
    /// CHECK: PDA checked by the instruction handler.
    #[account(mut,address=room.crank)]
    pub crank: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(mut,address=EPHEMERAL_VAULT_ID)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=hydra_api::ephemeral::ID)]
    pub hydra_program: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(mut,address=MAGIC_CONTEXT_ID)]
    pub magic_context: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(mut,address=FEE_VAULT)]
    pub magic_fee_vault: UncheckedAccount<'info>,
    /// CHECK: PDA checked by the instruction handler.
    #[account(mut)]
    pub permission_a: UncheckedAccount<'info>,
    /// CHECK: PDA checked by the instruction handler.
    #[account(mut)]
    pub permission_b: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=per::ACL_ID)]
    pub permission_program: UncheckedAccount<'info>,
}
#[derive(Accounts)]
pub struct Finish<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut,seeds=[b"room",room.a.as_ref(),room.session_a.as_ref()],bump)]
    pub room: Box<Account<'info, Room>>,
    /// CHECK: Fixed PDA. Created at start and closed at finish, absent before start.
    #[account(seeds=[b"choice",room.key().as_ref(),&[0]],bump)]
    pub choice_a: UncheckedAccount<'info>,
    /// CHECK: Fixed PDA for the other seat, with the same lifetime.
    #[account(seeds=[b"choice",room.key().as_ref(),&[1]],bump)]
    pub choice_b: UncheckedAccount<'info>,
    /// CHECK: Checked against the room by finalize. Writable only when the
    /// match started and the crank exists.
    pub crank: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(mut,address=EPHEMERAL_VAULT_ID)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=hydra_api::ephemeral::ID)]
    pub hydra_program: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(mut,address=MAGIC_CONTEXT_ID)]
    pub magic_context: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(mut,address=FEE_VAULT)]
    pub magic_fee_vault: UncheckedAccount<'info>,
    /// CHECK: Validated and writable only for started matches in finalize.
    pub permission_a: UncheckedAccount<'info>,
    /// CHECK: Validated and writable only for started matches in finalize.
    pub permission_b: UncheckedAccount<'info>,
    /// CHECK: Pinned program or account address.
    #[account(address=per::ACL_ID)]
    pub permission_program: UncheckedAccount<'info>,
}

#[error_code]
pub enum MeasurementError {
    InvalidFeed,
    BadSigner,
    BadPhase,
    BadStake,
    Unavailable,
    InvalidMintPair,
}
