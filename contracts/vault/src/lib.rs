//! # doorbell-vault
//!
//! One contract, many customers. Each sub-account gets a Protocol 30 `W…`
//! deposit address (this contract's id + the sub-account id, CAP-84), and its
//! own rules run when money arrives:
//!
//! * **atomic path** — `deposit(from, token, W…, amount)` pulls the funds and
//!   runs the rules in the sender's transaction (no trust beyond this contract);
//! * **keeper path** — anyone pays the `W…` address with a plain SAC
//!   `transfer`; a keeper reads the `transfer` event (`to_muxed_id`) and calls
//!   `credit`. Keepers can only attribute funds that already arrived
//!   (solvency check) in strictly increasing event order (cursor).
//!
//! Unaudited. Testnet only.

#![no_std]

use soroban_sdk::{
    contract, contractimpl, token::TokenClient, Address, Env, MuxedAddress, String, Vec,
};

mod error;
mod events;
pub mod rules;
mod storage;
mod types;

#[cfg(test)]
mod test;

pub use error::Error;
pub use types::*;

use events::{
    Claimed, Credited, DustSkipped, Frozen, RulesSet, SlackClaimed, SubRegistered, TokenAllowed,
    Unattributed,
};
use storage::Key;

pub const HOUSE: u64 = 0;
pub const MAX_KEEPERS: u32 = 5;
pub const MAX_TOKENS: u32 = 8;
pub const MAX_BATCH: u32 = 32;

#[contract]
pub struct Vault;

fn require_admin(env: &Env) {
    storage::admin(env).require_auth();
}

fn require_controller(env: &Env, sub: &SubAccount) {
    match sub.controller {
        Controller::Admin => require_admin(env),
        Controller::Owner => sub.owner.require_auth(),
    }
}

fn not_paused(env: &Env) -> Result<(), Error> {
    if storage::paused(env) {
        Err(Error::Paused)
    } else {
        Ok(())
    }
}

fn vault_balance(env: &Env, token: &Address) -> i128 {
    TokenClient::new(env, token).balance(&env.current_contract_address())
}

fn credit_one(env: &Env, d: &Deposit) -> Result<(), Error> {
    match storage::sub(env, d.sub_id) {
        Some(sub) => {
            let a = rules::apply_deposit(env, d.sub_id, &sub.rules, &d.token, d.amount)?;
            Credited {
                sub_id: d.sub_id,
                token: d.token.clone(),
                amount: d.amount,
                event_id: d.event_id,
                to_subs: a.to_subs,
                paid_out: a.paid_out,
                to_claims: a.to_claims,
                locked: a.locked,
                kept: a.kept,
            }
            .publish(env);
        }
        None => {
            // Unknown id: park it with the house account. No rules run.
            let mut b = storage::bal(env, HOUSE, &d.token);
            b.free = b.free.checked_add(d.amount).ok_or(Error::Overflow)?;
            storage::set_bal(env, HOUSE, &d.token, &b);
            storage::add_liab(env, &d.token, d.amount)?;
            Unattributed {
                event_id: d.event_id,
                sub_id: d.sub_id,
                token: d.token.clone(),
                amount: d.amount,
            }
            .publish(env);
        }
    }
    Ok(())
}

#[contractimpl]
impl Vault {
    /// `admin` is normally a doorbell-guardian account. `keeper` may call `credit`.
    pub fn __constructor(env: Env, admin: Address, keeper: Address) {
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Keepers, &Vec::from_array(&env, [keeper]));
        s.set(&Key::NextSubId, &1u64);
        s.set(&Key::Cursor, &0u128);
        s.set(&Key::Paused, &false);
        storage::bump_instance(&env);
    }

    // ---------------- admin ----------------

    /// Allow-list a token (a Stellar Asset Contract). Deposits below `min_credit` are skipped as dust.
    pub fn allow_token(env: Env, token: Address, min_credit: i128) -> Result<(), Error> {
        require_admin(&env);
        if min_credit < 0 {
            return Err(Error::InvalidAmount);
        }
        let mut t = storage::tokens(&env);
        if !t.contains_key(token.clone()) && t.len() >= MAX_TOKENS {
            return Err(Error::TooManyTokens);
        }
        t.set(token.clone(), min_credit);
        env.storage().instance().set(&Key::Tokens, &t);
        TokenAllowed { token, min_credit }.publish(&env);
        storage::bump_instance(&env);
        Ok(())
    }

    pub fn set_keepers(env: Env, keepers: Vec<Address>) -> Result<(), Error> {
        require_admin(&env);
        if keepers.len() > MAX_KEEPERS {
            return Err(Error::TooManyKeepers);
        }
        env.storage().instance().set(&Key::Keepers, &keepers);
        storage::bump_instance(&env);
        Ok(())
    }

    pub fn pause(env: Env, paused: bool) {
        require_admin(&env);
        env.storage().instance().set(&Key::Paused, &paused);
        storage::bump_instance(&env);
    }

    /// Create a sub-account. Its deposit address is `W(this contract, id)`.
    pub fn register_sub(
        env: Env,
        owner: Address,
        label: String,
        controller: Controller,
        rules: Vec<Rule>,
        policy: SpendPolicy,
    ) -> Result<u64, Error> {
        require_admin(&env);
        if label.len() > rules::MAX_LABEL_BYTES {
            return Err(Error::LabelTooLong);
        }
        rules::validate(&env, 0, &rules)?;
        rules::validate_policy(&policy)?;
        let id = storage::next_sub_id(&env);
        let count = rules.len();
        storage::set_sub(
            &env,
            id,
            &SubAccount {
                owner: owner.clone(),
                label: label.clone(),
                controller,
                frozen: false,
                rules,
                policy,
            },
        );
        env.storage()
            .instance()
            .set(&Key::NextSubId, &id.checked_add(1).ok_or(Error::Overflow)?);
        SubRegistered {
            sub_id: id,
            owner,
            label,
        }
        .publish(&env);
        RulesSet { sub_id: id, count }.publish(&env);
        storage::bump_instance(&env);
        Ok(id)
    }

    pub fn freeze_sub(env: Env, sub_id: u64, frozen: bool) -> Result<(), Error> {
        require_admin(&env);
        let mut s = storage::sub(&env, sub_id).ok_or(Error::UnknownSub)?;
        s.frozen = frozen;
        storage::set_sub(&env, sub_id, &s);
        Frozen { sub_id, frozen }.publish(&env);
        Ok(())
    }

    /// Take tokens nobody is owed (dust, direct transfers without an id). Never touches liabilities.
    pub fn claim_slack(env: Env, token: Address, to: Address, amount: i128) -> Result<(), Error> {
        require_admin(&env);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > Self::slack(env.clone(), token.clone()) {
            return Err(Error::ExceedsSlack);
        }
        TokenClient::new(&env, &token).transfer(
            &env.current_contract_address(),
            MuxedAddress::from(to.clone()),
            &amount,
        );
        SlackClaimed { token, to, amount }.publish(&env);
        Ok(())
    }

    // ---------------- controller ----------------

    pub fn set_rules(env: Env, sub_id: u64, rules: Vec<Rule>) -> Result<(), Error> {
        let mut s = storage::sub(&env, sub_id).ok_or(Error::UnknownSub)?;
        require_controller(&env, &s);
        rules::validate(&env, sub_id, &rules)?;
        let count = rules.len();
        s.rules = rules;
        storage::set_sub(&env, sub_id, &s);
        RulesSet { sub_id, count }.publish(&env);
        storage::bump_instance(&env);
        Ok(())
    }

    pub fn set_policy(env: Env, sub_id: u64, policy: SpendPolicy) -> Result<(), Error> {
        let mut s = storage::sub(&env, sub_id).ok_or(Error::UnknownSub)?;
        require_controller(&env, &s);
        rules::validate_policy(&policy)?;
        s.policy = policy;
        storage::set_sub(&env, sub_id, &s);
        Ok(())
    }

    // ---------------- money in ----------------

    /// Atomic path: pulls `amount` from `from` and runs the sub-account's rules
    /// in this transaction. `to` must be a W address of this vault.
    pub fn deposit(
        env: Env,
        from: Address,
        token: Address,
        to: MuxedAddress,
        amount: i128,
    ) -> Result<(), Error> {
        from.require_auth();
        not_paused(&env)?;
        let me = env.current_contract_address();
        let sub_id = to.id().ok_or(Error::NotMuxed)?;
        if to.address() != me {
            return Err(Error::NotMuxed);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount < storage::min_credit(&env, &token)? {
            return Err(Error::BelowMinimum);
        }
        if storage::sub(&env, sub_id).is_none() {
            return Err(Error::UnknownSub);
        }
        // Plain (non-muxed) destination: keepers ignore this transfer, so it is never counted twice.
        TokenClient::new(&env, &token).transfer(&from, MuxedAddress::from(me), &amount);
        credit_one(
            &env,
            &Deposit {
                event_id: 0,
                token,
                sub_id,
                amount,
            },
        )?;
        storage::bump_instance(&env);
        Ok(())
    }

    /// Keeper path: attribute already-arrived payments (from SAC `transfer`
    /// events to `W(this, sub_id)`) and run each sub-account's rules.
    /// Returns how many deposits were credited (dust is skipped).
    pub fn credit(env: Env, keeper: Address, batch: Vec<Deposit>) -> Result<u32, Error> {
        keeper.require_auth();
        if !storage::keepers(&env).contains(&keeper) {
            return Err(Error::NotKeeper);
        }
        not_paused(&env)?;
        if batch.is_empty() || batch.len() > MAX_BATCH {
            return Err(Error::BadBatch);
        }
        let mut cursor = storage::cursor(&env);
        let mut credited = 0u32;
        for d in batch.iter() {
            if d.event_id <= cursor {
                return Err(Error::Replay);
            }
            cursor = d.event_id;
            if d.amount <= 0 {
                return Err(Error::InvalidAmount);
            }
            if d.amount < storage::min_credit(&env, &d.token)? {
                DustSkipped {
                    event_id: d.event_id,
                    token: d.token.clone(),
                    amount: d.amount,
                }
                .publish(&env);
                continue;
            }
            // Solvency: never promise more than the vault actually holds.
            let owed = storage::liab(&env, &d.token)
                .checked_add(d.amount)
                .ok_or(Error::Overflow)?;
            if owed > vault_balance(&env, &d.token) {
                return Err(Error::Insolvent);
            }
            credit_one(&env, &d)?;
            credited += 1;
        }
        env.storage().instance().set(&Key::Cursor, &cursor);
        storage::bump_instance(&env);
        Ok(credited)
    }

    // ---------------- money out ----------------

    /// Pull a payout that could not be pushed (e.g. missing trustline).
    pub fn claim(env: Env, to: Address, token: Address) -> Result<i128, Error> {
        to.require_auth();
        let amount = storage::claim(&env, &to, &token);
        if amount == 0 {
            return Err(Error::NothingToClaim);
        }
        storage::set_claim(&env, &to, &token, 0);
        storage::add_liab(&env, &token, -amount)?;
        TokenClient::new(&env, &token).transfer(
            &env.current_contract_address(),
            MuxedAddress::from(to.clone()),
            &amount,
        );
        Claimed { to, token, amount }.publish(&env);
        Ok(amount)
    }

    // ---------------- views ----------------

    pub fn config(env: Env) -> Config {
        Config {
            admin: storage::admin(&env),
            keepers: storage::keepers(&env),
            next_sub_id: storage::next_sub_id(&env),
            cursor: storage::cursor(&env),
            paused: storage::paused(&env),
            tokens: storage::tokens(&env).keys(),
        }
    }

    pub fn min_credit(env: Env, token: Address) -> Option<i128> {
        storage::tokens(&env).get(token)
    }

    pub fn sub(env: Env, sub_id: u64) -> Option<SubAccount> {
        storage::sub(&env, sub_id)
    }

    /// Balance with matured tranches already counted as free.
    pub fn balance(env: Env, sub_id: u64, token: Address) -> Balance {
        let mut b = storage::bal(&env, sub_id, &token);
        let _ = rules::release_matured(&env, &mut b);
        b
    }

    pub fn cursor(env: Env) -> u128 {
        storage::cursor(&env)
    }

    pub fn liabilities(env: Env, token: Address) -> i128 {
        storage::liab(&env, &token)
    }

    /// Tokens held but owed to nobody.
    pub fn slack(env: Env, token: Address) -> i128 {
        vault_balance(&env, &token) - storage::liab(&env, &token)
    }

    pub fn claimable(env: Env, to: Address, token: Address) -> i128 {
        storage::claim(&env, &to, &token)
    }
}
