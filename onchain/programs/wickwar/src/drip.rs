use super::*;
use anchor_lang::solana_program::{program_option::COption, program_pack::Pack};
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
pub struct InitTestMint<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: Anchor validates the SPL-owned PDA and initialize_one checks its mint data.
    #[account(init_if_needed,payer=payer,seeds=[b"test_mint".as_ref(),&[index]],bump,
        space=Mint::LEN,owner=token::ID)]
    pub mint: UncheckedAccount<'info>,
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
    for (index, mint) in [&c.mint0, &c.mint1].into_iter().enumerate() {
        initialize_mint(mint, &c.token_program, coins::test_decimals(index as u8)?)?;
    }
    Ok(())
}

fn initialize_mint<'info>(
    mint: &UncheckedAccount<'info>,
    program: &Program<'info, Token>,
    decimals: u8,
) -> Result<()> {
    token::initialize_mint2(
        CpiContext::new(
            program.key(),
            token::InitializeMint2 {
                mint: mint.to_account_info(),
            },
        ),
        decimals,
        &mint.key(),
        None,
    )
}

pub(super) fn initialized(data: &[u8], key: Pubkey, decimals: u8) -> Result<bool> {
    let mint = token::spl_token::state::Mint::unpack_unchecked(data)?;
    if !mint.is_initialized {
        return Ok(false);
    }
    require!(
        mint.decimals == decimals
            && mint.mint_authority == COption::Some(key)
            && mint.freeze_authority.is_none(),
        MeasurementError::InvalidMintPair
    );
    Ok(true)
}

pub fn initialize_one(c: &InitTestMint, index: u8) -> Result<()> {
    enabled()?;
    let decimals = coins::test_decimals(index)?;
    if initialized(&c.mint.try_borrow_data()?, c.mint.key(), decimals)? {
        return Ok(());
    }
    initialize_mint(&c.mint, &c.token_program, decimals)
}

pub(super) fn amount(index: u8) -> Result<u64> {
    enabled()?;
    let decimals = coins::test_decimals(index)?;
    Ok(coins::COINS[usize::from(index)].faucet_tokens * 10u64.pow(decimals.into()))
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
