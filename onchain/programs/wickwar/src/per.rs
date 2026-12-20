use crate::*;
use anchor_lang::solana_program::{instruction::Instruction, program::invoke, system_instruction};
use anchor_lang::system_program::{transfer, Transfer};
pub use ephemeral_rollups_sdk::consts::PERMISSION_PROGRAM_ID as ACL_ID;
use ephemeral_rollups_sdk::{
    access_control::{
        instructions::{
            CloseEphemeralPermissionCpi, CreateEphemeralPermissionCpi, UpdateEphemeralPermissionCpi,
        },
        structs::{EphemeralMembersArgs, EphemeralPermission, Member, TX_LOGS_FLAG},
    },
    consts::{EPHEMERAL_VAULT_ID, MAGIC_PROGRAM_ID},
    cpi::{delegate_account, DelegateAccounts, DelegateConfig, DELEGATION_PROGRAM_ID},
    ephemeral_accounts::rent,
};

const TEE: Pubkey = pubkey!("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");

#[derive(Accounts)]
pub struct DelegateMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: Deserialize and verify PDA in delegate. Ownership changes during CPI,
    /// so Anchor must not serialize the account at instruction exit.
    #[account(mut, owner = crate::ID)]
    pub room: UncheckedAccount<'info>,
    /// CHECK: Fixed seat PDA created by this program.
    #[account(mut, owner = crate::ID, seeds = [b"choice", room.key().as_ref(), &[0]], bump)]
    pub choice_a: UncheckedAccount<'info>,
    /// CHECK: Fixed seat PDA created by this program.
    #[account(mut, owner = crate::ID, seeds = [b"choice", room.key().as_ref(), &[1]], bump)]
    pub choice_b: UncheckedAccount<'info>,

    /// CHECK: Created by the SDK under the owner program.
    #[account(mut, seeds = [b"buffer", room.key().as_ref()], bump)]
    pub buffer_room: UncheckedAccount<'info>,
    /// CHECK: PDA validated by the fixed delegation program.
    #[account(mut)]
    pub delegation_record_room: UncheckedAccount<'info>,
    /// CHECK: PDA validated by the fixed delegation program.
    #[account(mut)]
    pub delegation_metadata_room: UncheckedAccount<'info>,
    /// CHECK: Created by the SDK under the owner program.
    #[account(mut, seeds = [b"buffer", choice_a.key().as_ref()], bump)]
    pub buffer_choice_a: UncheckedAccount<'info>,
    /// CHECK: PDA validated by the fixed delegation program.
    #[account(mut)]
    pub delegation_record_choice_a: UncheckedAccount<'info>,
    /// CHECK: PDA validated by the fixed delegation program.
    #[account(mut)]
    pub delegation_metadata_choice_a: UncheckedAccount<'info>,
    /// CHECK: Created by the SDK under the owner program.
    #[account(mut, seeds = [b"buffer", choice_b.key().as_ref()], bump)]
    pub buffer_choice_b: UncheckedAccount<'info>,
    /// CHECK: PDA validated by the fixed delegation program.
    #[account(mut)]
    pub delegation_record_choice_b: UncheckedAccount<'info>,
    /// CHECK: PDA validated by the fixed delegation program.
    #[account(mut)]
    pub delegation_metadata_choice_b: UncheckedAccount<'info>,

    /// CHECK: The program that will recover the accounts.
    #[account(address = crate::ID)]
    pub owner_program: UncheckedAccount<'info>,
    /// CHECK: Only the official delegation program can receive ownership.
    #[account(address = DELEGATION_PROGRAM_ID)]
    pub delegation_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub(super) fn reimburse<'info>(
    room: &AccountInfo<'info>,
    payer: &AccountInfo<'info>,
    rent: &Rent,
    sync: impl FnOnce(&Instruction, &[AccountInfo<'info>]) -> std::result::Result<(), ProgramError>,
) -> Result<()> {
    let remaining = room
        .lamports()
        .checked_sub(HOST_SHARE)
        .ok_or(ProgramError::InsufficientFunds)?;
    if !rent.is_exempt(remaining, room.data_len()) {
        return Err(ProgramError::AccountNotRentExempt.into());
    }
    room.sub_lamports(HOST_SHARE)?;
    payer.add_lamports(HOST_SHARE)?;
    // Agave syncs only the next CPI's accounts before checking the lamport delta.
    // Include both sides before the first payer-to-choice transfer.
    sync(
        &system_instruction::transfer(payer.key, room.key, 0),
        &[payer.clone(), room.clone()],
    )?;
    Ok(())
}

pub fn delegate(ctx: Context<DelegateMatch>) -> Result<()> {
    let a = ctx.accounts;
    let mut room = Box::new(Room::try_deserialize(&mut &a.room.try_borrow_data()?[..])?);
    let room_seeds: &[&[u8]] = &[b"room", room.a.as_ref(), room.session_a.as_ref()];
    require_keys_eq!(
        Pubkey::find_program_address(room_seeds, &crate::ID).0,
        a.room.key()
    );
    require_eq!(room.phase, JOINED);
    require!(
        Clock::get()?.unix_timestamp < room.created_at + 120,
        MeasurementError::BadPhase
    );
    // Flush phase before the SDK copies the account into its delegation buffer.
    room.phase = DELEGATED;
    room.try_serialize(&mut &mut a.room.try_borrow_mut_data()?[..])?;

    let system = a.system_program.to_account_info();
    reimburse(&a.room, &a.payer, &Rent::get()?, |ix, accounts| {
        invoke(ix, &[accounts, &[system.clone()]].concat())
    })?;
    for choice in [&a.choice_a, &a.choice_b] {
        transfer(
            CpiContext::new(
                a.system_program.key(),
                Transfer {
                    from: a.payer.to_account_info(),
                    to: choice.to_account_info(),
                },
            ),
            rent(EphemeralPermission::size_of(2) as u32),
        )?;
    }
    let key = a.room.key();
    let seeds_a: &[&[u8]] = &[b"choice", key.as_ref(), &[0]];
    let seeds_b: &[&[u8]] = &[b"choice", key.as_ref(), &[1]];
    for (pda, seeds, buffer, delegation_record, delegation_metadata) in [
        (
            &a.choice_a,
            seeds_a,
            &a.buffer_choice_a,
            &a.delegation_record_choice_a,
            &a.delegation_metadata_choice_a,
        ),
        (
            &a.choice_b,
            seeds_b,
            &a.buffer_choice_b,
            &a.delegation_record_choice_b,
            &a.delegation_metadata_choice_b,
        ),
        (
            &a.room,
            room_seeds,
            &a.buffer_room,
            &a.delegation_record_room,
            &a.delegation_metadata_room,
        ),
    ] {
        delegate_account(
            DelegateAccounts {
                payer: &a.payer,
                pda,
                owner_program: &a.owner_program,
                buffer,
                delegation_record,
                delegation_metadata,
                delegation_program: &a.delegation_program,
                system_program: &a.system_program.to_account_info(),
            },
            seeds,
            DelegateConfig {
                validator: Some(TEE),
                // No periodic L1 snapshots of pending or locked choices.
                commit_frequency_ms: u32::MAX,
            },
        )?;
    }
    Ok(())
}

fn private_access(owner: Pubkey, session: Pubkey) -> EphemeralMembersArgs {
    EphemeralMembersArgs {
        is_private: true,
        members: [owner, session]
            .map(|pubkey| Member {
                pubkey,
                flags: TX_LOGS_FLAG,
            })
            .to_vec(),
    }
}

// Run atomically with start_match on the TEE before opening the first selection.
#[allow(clippy::too_many_arguments)]
pub fn init_permissions<'info>(
    room: &Account<'info, Room>,
    choice_a: &AccountInfo<'info>,
    choice_b: &AccountInfo<'info>,
    permission_a: &AccountInfo<'info>,
    permission_b: &AccountInfo<'info>,
    vault: &AccountInfo<'info>,
    magic_program: &AccountInfo<'info>,
    permission_program: &AccountInfo<'info>,
) -> Result<()> {
    require_keys_eq!(vault.key(), EPHEMERAL_VAULT_ID);
    require_keys_eq!(magic_program.key(), MAGIC_PROGRAM_ID);
    require_keys_eq!(permission_program.key(), ACL_ID);
    require_eq!(room.phase, DELEGATED);
    let key = room.key();
    for (seat, choice, permission, owner, session) in [
        (0u8, choice_a, permission_a, room.a, room.session_a),
        (1u8, choice_b, permission_b, room.b, room.session_b),
    ] {
        let (expected, bump) =
            Pubkey::find_program_address(&[b"choice", key.as_ref(), &[seat]], &crate::ID);
        require_keys_eq!(choice.key(), expected);
        require_keys_eq!(
            permission.key(),
            EphemeralPermission::find_pda(choice.key).0
        );
        let seeds: &[&[&[u8]]] = &[&[b"choice", key.as_ref(), &[seat], &[bump]]];
        if permission.data_is_empty() {
            CreateEphemeralPermissionCpi {
                payer: choice.clone(),
                permissioned_account: choice.clone(),
                permission: permission.clone(),
                vault: vault.clone(),
                magic_program: magic_program.clone(),
                permission_program: permission_program.clone(),
                args: private_access(owner, session),
            }
            .invoke_signed(seeds)?;
        } else {
            UpdateEphemeralPermissionCpi {
                payer: choice.clone(),
                authority: choice.clone(),
                authority_is_signer: false,
                permissioned_account: choice.clone(),
                permission: permission.clone(),
                vault: vault.clone(),
                magic_program: magic_program.clone(),
                permission_program: permission_program.clone(),
                args: private_access(owner, session),
            }
            .invoke_signed(seeds)?;
        }
    }
    Ok(())
}

pub fn permission_address(choice: Pubkey) -> Pubkey {
    EphemeralPermission::find_pda(&choice).0
}

pub fn close_permissions<'i>(
    room: Pubkey,
    choices: [AccountInfo<'i>; 2],
    permissions: [&AccountInfo<'i>; 2],
    vault: &AccountInfo<'i>,
    magic: &AccountInfo<'i>,
    acl: &AccountInfo<'i>,
) -> Result<()> {
    for (seat, (choice, permission)) in choices.into_iter().zip(permissions).enumerate() {
        require_keys_eq!(permission.key(), permission_address(choice.key()));
        // A missing permission needs no cleanup.
        if permission.data_is_empty() {
            continue;
        }
        let seat = [seat as u8];
        let (expected, bump) =
            Pubkey::find_program_address(&[b"choice", room.as_ref(), &seat], &crate::ID);
        require_keys_eq!(choice.key(), expected);
        CloseEphemeralPermissionCpi {
            payer: choice.clone(),
            authority: choice.clone(),
            authority_is_signer: false,
            permissioned_account: choice,
            permission: permission.clone(),
            vault: vault.clone(),
            magic_program: magic.clone(),
            permission_program: acl.clone(),
        }
        .invoke_signed(&[&[b"choice", room.as_ref(), &seat, &[bump]]])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ephemeral_rollups_sdk::access_control::structs::AUTHORITY_FLAG;

    #[test]
    fn only_player_and_session_can_read_and_neither_can_edit_acl() {
        let owner = Pubkey::new_unique();
        let session = Pubkey::new_unique();
        let acl = private_access(owner, session);
        assert!(acl.is_private);
        assert_eq!(acl.members.len(), 2);
        assert_eq!(acl.members[0].pubkey, owner);
        assert_eq!(acl.members[1].pubkey, session);
        assert!(acl
            .members
            .iter()
            .all(|member| member.flags & AUTHORITY_FLAG == 0));
    }
}
