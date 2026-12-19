use anchor_lang::prelude::*;
use anchor_lang::solana_program::sysvar::SysvarId;
use anchor_lang::system_program::{transfer, Transfer};
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::consts::{EPHEMERAL_VAULT_ID, MAGIC_PROGRAM_ID};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::crank::hydra::{
    ephemeral as hydra_cpi, find_ephemeral_crank_pda, require_hydra_crank, CreateArgs,
};
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;
use ephemeral_rollups_sdk::ephemeral_accounts::rent as ephemeral_rent;
use hydra_api::instruction::{SchedMeta, ScheduledIx};
use hydra_api::state::{crank_account_size, region_len_for};

mod oracle;
use oracle::{is_fresh, read_feed, BONK_FEED, PENGU_FEED};

#[cfg(test)]
mod tests;

declare_id!("5RVnqcHLmNHvWRHWRX9XbmSdkPGV4c825J19k3evDjJY");

const STATE_SEED: &[u8] = b"state";
const DEVNET_TEE_VALIDATOR: Pubkey = pubkey!("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
const INTERVAL_SLOTS: u64 = 50;
const ITERATIONS: u64 = 1320;
const CANDLE_SECONDS: i64 = 20;
const TICK_CAPACITY: usize = 64;
const CANDLE_CAPACITY: usize = 32;
const RATIO_SCALE: u128 = 1_000_000_000_000_000_000;

#[ephemeral]
#[program]
pub mod fitil_deneme {
    use super::*;

    pub fn init(ctx: Context<InitState>) -> Result<()> {
        let state = &mut ctx.accounts.state;
        state.payer = ctx.accounts.payer.key();

        let (metas, data) = scheduled_tick(state.key());
        let crank_size = crank_account_size(region_len_for(metas.len(), data.len()));
        // The delegated state sponsors ephemeral rent on the TEE.
        transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                Transfer {
                    from: ctx.accounts.payer.to_account_info(),
                    to: state.to_account_info(),
                },
            ),
            ephemeral_rent(crank_size as u32),
        )?;
        Ok(())
    }

    pub fn delegate(ctx: Context<DelegateInput>) -> Result<()> {
        let payer = ctx.accounts.payer.key();
        ctx.accounts.delegate_pda(
            &ctx.accounts.payer,
            &[STATE_SEED, payer.as_ref()],
            DelegateConfig {
                validator: Some(DEVNET_TEE_VALIDATOR),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    pub fn schedule(ctx: Context<Schedule>, seed: [u8; 32]) -> Result<()> {
        let state = &mut ctx.accounts.state;
        require_keys_eq!(
            state.crank,
            Pubkey::default(),
            MeasurementError::AlreadyScheduled
        );
        let (expected_crank, _) = find_ephemeral_crank_pda(&state.key().to_bytes(), &seed);
        require_keys_eq!(
            ctx.accounts.crank.key(),
            Pubkey::new_from_array(expected_crank.to_bytes()),
            MeasurementError::WrongCrank
        );
        let (metas, data) = scheduled_tick(state.key());
        let payer = ctx.accounts.payer.key();
        hydra_cpi::create(
            &state.to_account_info(),
            &ctx.accounts.crank.to_account_info(),
            &ctx.accounts.vault.to_account_info(),
            &ctx.accounts.magic_program.to_account_info(),
            &CreateArgs {
                seed,
                authority: state.key().to_bytes(),
                start_slot: Clock::get()?.slot + INTERVAL_SLOTS,
                interval_slots: INTERVAL_SLOTS,
                remaining: ITERATIONS,
                priority_tip: 0,
                cu_limit: 0,
                scheduled: &[ScheduledIx {
                    program_id: crate::ID.to_bytes(),
                    metas: &metas,
                    data: &data,
                }],
            },
            &[&[STATE_SEED, payer.as_ref(), &[ctx.bumps.state]]],
        )?;
        state.crank = ctx.accounts.crank.key();
        Ok(())
    }

    pub fn tick(ctx: Context<Tick>) -> Result<()> {
        let state = &mut ctx.accounts.state;
        require!(
            state.crank != Pubkey::default(),
            MeasurementError::WrongCrank
        );
        require_hydra_crank(
            &ctx.accounts.instructions_sysvar.to_account_info(),
            &state.crank,
            0,
        )?;

        let clock = Clock::get()?;
        let bonk = read_feed(&ctx.accounts.bonk.to_account_info(), BONK_FEED)?;
        let pengu = read_feed(&ctx.accounts.pengu.to_account_info(), PENGU_FEED)?;
        let now = clock.unix_timestamp;
        state.record(TickSample {
            slot: clock.slot,
            unix_timestamp: now,
            bonk_price: bonk.mantissa,
            pengu_price: pengu.mantissa,
            bonk_publish_time: bonk.publish_time,
            pengu_publish_time: pengu.publish_time,
            fresh: is_fresh(now, bonk.publish_time) && is_fresh(now, pengu.publish_time),
        });
        Ok(())
    }

    pub fn cancel(ctx: Context<Schedule>) -> Result<()> {
        let state = &mut ctx.accounts.state;
        if state.crank == Pubkey::default() {
            return Ok(());
        }
        require_keys_eq!(
            ctx.accounts.crank.key(),
            state.crank,
            MeasurementError::WrongCrank
        );
        if !ctx.accounts.crank.data_is_empty() {
            // Hydra ephemeral Cancel uses the authority as the rent refund signer.
            // The state is both that authority and the balance recipient.
            let payer = ctx.accounts.payer.key();
            let state_info = state.to_account_info();
            hydra_cpi::cancel(
                &state_info,
                &ctx.accounts.crank.to_account_info(),
                &state_info,
                &ctx.accounts.vault.to_account_info(),
                &ctx.accounts.magic_program.to_account_info(),
                &[&[STATE_SEED, payer.as_ref(), &[ctx.bumps.state]]],
            )?;
        }
        state.crank = Pubkey::default();
        Ok(())
    }

    pub fn undelegate(ctx: Context<UndelegateInput>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.state.crank,
            Pubkey::default(),
            MeasurementError::AlreadyScheduled
        );
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.state.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }

    pub fn close(_ctx: Context<CloseState>) -> Result<()> {
        Ok(())
    }
}

fn scheduled_tick(state: Pubkey) -> ([SchedMeta; 4], Vec<u8>) {
    (
        [
            SchedMeta::writable(state.to_bytes()),
            SchedMeta::readonly(Instructions::id().to_bytes()),
            SchedMeta::readonly(BONK_FEED.to_bytes()),
            SchedMeta::readonly(PENGU_FEED.to_bytes()),
        ],
        anchor_lang::InstructionData::data(&crate::instruction::Tick {}),
    )
}

#[derive(Accounts)]
pub struct InitState<'info> {
    #[account(init, payer = payer, space = 8 + State::INIT_SPACE, seeds = [STATE_SEED, payer.key().as_ref()], bump)]
    pub state: Account<'info, State>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateInput<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: The state PDA and owner are verified before delegation.
    #[account(mut, del, seeds = [STATE_SEED, payer.key().as_ref()], bump, owner = crate::ID)]
    pub pda: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Schedule<'info> {
    pub payer: Signer<'info>,
    #[account(mut, has_one = payer, seeds = [STATE_SEED, payer.key().as_ref()], bump)]
    pub state: Account<'info, State>,
    /// CHECK: The schedule or cancellation handler checks the crank address.
    #[account(mut)]
    pub crank: UncheckedAccount<'info>,
    /// CHECK: Fixed ephemeral rent vault address.
    #[account(mut, address = EPHEMERAL_VAULT_ID)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Fixed Magic program address.
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
    /// CHECK: Fixed Hydra ephemeral program address.
    #[account(address = hydra_api::ephemeral::ID)]
    pub hydra_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Tick<'info> {
    #[account(mut, seeds = [STATE_SEED, state.payer.as_ref()], bump)]
    pub state: Account<'info, State>,
    /// CHECK: The instructions sysvar authenticates the crank.
    #[account(address = Instructions::id())]
    pub instructions_sysvar: UncheckedAccount<'info>,
    /// CHECK: Address, owner and data are checked before use.
    pub bonk: UncheckedAccount<'info>,
    /// CHECK: Address, owner and data are checked before use.
    pub pengu: UncheckedAccount<'info>,
}

#[commit]
#[derive(Accounts)]
pub struct UndelegateInput<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, has_one = payer, seeds = [STATE_SEED, payer.key().as_ref()], bump)]
    pub state: Account<'info, State>,
}

#[derive(Accounts)]
pub struct CloseState<'info> {
    #[account(mut, close = payer, has_one = payer, seeds = [STATE_SEED, payer.key().as_ref()], bump,
        constraint = state.crank == Pubkey::default() @ MeasurementError::AlreadyScheduled)]
    pub state: Account<'info, State>,
    #[account(mut)]
    pub payer: Signer<'info>,
}

#[account]
#[derive(Default, InitSpace)]
pub struct State {
    pub payer: Pubkey,
    pub crank: Pubkey,
    pub tick_count: u64,
    #[max_len(64)]
    pub ticks: Vec<TickSample>,
    pub active_candle: Candle,
    pub candle_count: u64,
    #[max_len(32)]
    pub candles: Vec<Candle>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace)]
pub struct TickSample {
    pub slot: u64,
    pub unix_timestamp: i64,
    pub bonk_price: i64,
    pub pengu_price: i64,
    pub bonk_publish_time: i64,
    pub pengu_publish_time: i64,
    pub fresh: bool,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace)]
pub struct Candle {
    pub start_timestamp: i64,
    pub high: u128,
    pub low: u128,
    pub sample_count: u64,
}

impl State {
    fn record(&mut self, sample: TickSample) {
        let start = sample.unix_timestamp.div_euclid(CANDLE_SECONDS) * CANDLE_SECONDS;
        if self.tick_count == 0 || start > self.active_candle.start_timestamp {
            if self.active_candle.sample_count > 0 {
                push_ring(
                    &mut self.candles,
                    self.candle_count,
                    CANDLE_CAPACITY,
                    self.active_candle,
                );
                self.candle_count += 1;
            }
            self.active_candle = Candle {
                start_timestamp: start,
                ..Candle::default()
            };
        }
        let candle = &mut self.active_candle;
        if sample.fresh && start == candle.start_timestamp {
            let ratio = (sample.bonk_price as u128 * RATIO_SCALE) / sample.pengu_price as u128;
            if candle.sample_count == 0 {
                candle.high = ratio;
                candle.low = ratio;
            } else {
                candle.high = candle.high.max(ratio);
                candle.low = candle.low.min(ratio);
            }
            candle.sample_count += 1;
        }
        push_ring(&mut self.ticks, self.tick_count, TICK_CAPACITY, sample);
        self.tick_count += 1;
    }
}

fn push_ring<T>(ring: &mut Vec<T>, count: u64, capacity: usize, value: T) {
    let index = (count % capacity as u64) as usize;
    if ring.len() < capacity {
        ring.push(value);
    } else {
        ring[index] = value;
    }
}

#[error_code]
pub enum MeasurementError {
    #[msg("The oracle account or its price update is invalid.")]
    InvalidFeed,
    #[msg("The measurement already has a scheduled crank.")]
    AlreadyScheduled,
    #[msg("The crank account does not match this measurement.")]
    WrongCrank,
}
