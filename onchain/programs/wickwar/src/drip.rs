use super::*;
use anchor_spl::token::{self, Mint, MintTo, Token, TokenAccount};

// Each test mint is its own PDA authority. No freeze authority is installed.
#[derive(Accounts)]
pub struct InitTestMints<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: Fresh SPL-owned PDA initialized by initialize_mint2 below.
    #[account(init, payer = payer, seeds = [b"test_mint".as_ref(), &[0]], bump,
        space = Mint::LEN, owner = token::ID)]
    pub mint0: UncheckedAccount<'info>,
    /// CHECK: Fresh SPL-owned PDA initialized by initialize_mint2 below.
    #[account(init, payer = payer, seeds = [b"test_mint".as_ref(), &[1]], bump,
        space = Mint::LEN, owner = token::ID)]
    pub mint1: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(index: u8)]
pub struct Faucet<'info> {
    pub caller: Signer<'info>,
    #[account(mut, seeds = [b"test_mint", &[index]], bump)]
    pub mint: Account<'info, Mint>,
    #[account(mut, token::authority = caller, token::mint = mint)]
    pub destination: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

pub(super) fn enabled() -> Result<()> {
    require!(!cfg!(feature = "mainnet"), MeasurementError::Unavailable);
    Ok(())
}

pub fn initialize(c: &InitTestMints) -> Result<()> {
    enabled()?;
    for (mint, decimals) in [(&c.mint0, 5), (&c.mint1, 6)] {
        token::initialize_mint2(
            CpiContext::new(
                c.token_program.key(),
                token::InitializeMint2 {
                    mint: mint.to_account_info(),
                },
            ),
            decimals,
            &mint.key(),
            None,
        )?;
    }
    Ok(())
}

pub(super) fn amount(index: u8) -> Result<u64> {
    enabled()?;
    match index {
        0 => Ok(10_000_000 * 100_000),
        1 => Ok(10_000 * 1_000_000),
        _ => err!(MeasurementError::InvalidMintPair),
    }
}

pub(super) fn check_destination(caller: Pubkey, mint: Pubkey, ata: Pubkey) -> Result<()> {
    require_keys_eq!(ata, funds::recipient(caller, mint));
    Ok(())
}

pub fn issue(c: &Faucet, index: u8, bump: u8) -> Result<()> {
    let units = amount(index)?;
    check_destination(c.caller.key(), c.mint.key(), c.destination.key())?;
    token::mint_to(
        CpiContext::new_with_signer(
            c.token_program.key(),
            MintTo {
                mint: c.mint.to_account_info(),
                to: c.destination.to_account_info(),
                authority: c.mint.to_account_info(),
            },
            &[&[b"test_mint", &[index], &[bump]]],
        ),
        units,
    )
}
