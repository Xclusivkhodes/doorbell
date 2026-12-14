//! # doorbell-guardian
//!
//! The admin account for a Doorbell vault. It is a custom Soroban account
//! (`__check_auth`) with two ways to authorize:
//!
//! * **Primary** — the account verifies no signature itself. It forwards the
//!   authorization to exactly one registered primary signer using Protocol 27
//!   delegated auth (CAP-71: `get_delegated_signers` + `delegate_auth`). The
//!   primary can be any Stellar address: a `G…` wallet key or another smart
//!   account (for example a passkey wallet). The primary can do anything.
//! * **Recovery** — an ML-DSA-65 (FIPS 204) signature over the Soroban auth
//!   payload, checked on-chain with the Protocol 30 host function (CAP-87),
//!   using the FIPS 204 context string [`RECOVERY_CONTEXT`]. Recovery may only
//!   call [`Guardian::start_recovery`] and [`Guardian::finish_recovery`] on
//!   this contract, and a new primary only takes effect after a delay that the
//!   current primary can cancel.
//!
//! Unaudited. Testnet only.

#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    Address, Bytes, BytesN, Env, Symbol, Vec,
};

#[cfg(test)]
mod test;

/// ML-DSA-65 encoded public key length (FIPS 204, Table 2).
pub const ML_DSA_65_PUBLIC_KEY_LEN: u32 = 1952;
/// ML-DSA-65 signature length (FIPS 204, Table 2).
pub const ML_DSA_65_SIGNATURE_LEN: u32 = 3309;
/// FIPS 204 context string. Signers must use exactly these bytes.
pub const RECOVERY_CONTEXT: &[u8] = b"doorbell-guardian:v1";
/// Upper bound for the recovery delay (365 days).
pub const MAX_RECOVERY_DELAY_SECS: u64 = 365 * 24 * 60 * 60;

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_BUMP: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// Primary auth must carry exactly one delegate: the registered primary.
    BadDelegates = 1,
    /// A recovery signature tried to authorize something other than
    /// `start_recovery` / `finish_recovery` on this guardian.
    RecoveryNotAllowed = 2,
    /// No recovery is pending.
    NoPendingRecovery = 3,
    /// The recovery delay has not passed yet.
    RecoveryNotReady = 4,
    /// The delay is larger than [`MAX_RECOVERY_DELAY_SECS`].
    DelayTooLong = 5,
    /// The new primary would be the guardian itself.
    SelfPrimary = 6,
}

/// The signature the guardian's `__check_auth` expects.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GuardianSig {
    /// Authorize through the delegated primary signer (CAP-71).
    Primary,
    /// Authorize with the ML-DSA-65 recovery key (CAP-87).
    Recovery(BytesN<3309>),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingRecovery {
    pub new_primary: Address,
    /// Ledger timestamp (seconds) after which `finish_recovery` succeeds.
    pub ready_at: u64,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Primary,
    RecoveryKey,
    RecoveryDelay,
    Pending,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PrimaryChanged {
    #[topic]
    pub new_primary: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryKeyChanged {
    pub key_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryStarted {
    #[topic]
    pub new_primary: Address,
    pub ready_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryCancelled {
    #[topic]
    pub new_primary: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryFinished {
    #[topic]
    pub new_primary: Address,
}

#[contract]
pub struct Guardian;

fn bump(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

fn this(env: &Env) -> Address {
    env.current_contract_address()
}

fn get_primary(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Primary)
        .expect("primary is set in the constructor")
}

fn check_delay(secs: u64) -> Result<(), Error> {
    if secs > MAX_RECOVERY_DELAY_SECS {
        Err(Error::DelayTooLong)
    } else {
        Ok(())
    }
}

/// Drops a pending recovery (if any). Any primary-authorized key change
/// does this: the primary has just proven it is alive, and rotating a
/// possibly-compromised recovery key must also kill what that key started.
fn clear_pending(env: &Env) {
    let pending: Option<PendingRecovery> = env.storage().instance().get(&DataKey::Pending);
    if let Some(p) = pending {
        env.storage().instance().remove(&DataKey::Pending);
        RecoveryCancelled {
            new_primary: p.new_primary,
        }
        .publish(env);
    }
}

fn store_recovery_key(env: &Env, key: &BytesN<1952>) {
    env.storage().instance().set(&DataKey::RecoveryKey, key);
    let key_bytes: Bytes = key.clone().into();
    RecoveryKeyChanged {
        key_hash: env.crypto().sha256(&key_bytes).to_bytes(),
    }
    .publish(env);
}

#[contractimpl]
impl Guardian {
    pub fn __constructor(
        env: Env,
        primary: Address,
        recovery_key: BytesN<1952>,
        recovery_delay_secs: u64,
    ) -> Result<(), Error> {
        check_delay(recovery_delay_secs)?;
        if primary == this(&env) {
            return Err(Error::SelfPrimary);
        }
        let s = env.storage().instance();
        s.set(&DataKey::Primary, &primary);
        s.set(&DataKey::RecoveryDelay, &recovery_delay_secs);
        store_recovery_key(&env, &recovery_key);
        PrimaryChanged {
            new_primary: primary,
        }
        .publish(&env);
        bump(&env);
        Ok(())
    }

    // ---- primary-only administration (the recovery key cannot call these) ----

    /// Replace the primary signer. Authorized by the guardian itself (so the
    /// current primary). Cancels a pending recovery.
    pub fn set_primary(env: Env, new_primary: Address) -> Result<(), Error> {
        this(&env).require_auth();
        if new_primary == this(&env) {
            return Err(Error::SelfPrimary);
        }
        env.storage()
            .instance()
            .set(&DataKey::Primary, &new_primary);
        clear_pending(&env);
        PrimaryChanged { new_primary }.publish(&env);
        bump(&env);
        Ok(())
    }

    /// Rotate the ML-DSA-65 recovery public key. Cancels a pending recovery.
    pub fn set_recovery_key(env: Env, recovery_key: BytesN<1952>) {
        this(&env).require_auth();
        clear_pending(&env);
        store_recovery_key(&env, &recovery_key);
        bump(&env);
    }

    pub fn set_recovery_delay(env: Env, secs: u64) -> Result<(), Error> {
        this(&env).require_auth();
        check_delay(secs)?;
        env.storage().instance().set(&DataKey::RecoveryDelay, &secs);
        bump(&env);
        Ok(())
    }

    /// Cancel a pending recovery. Only the primary can authorize this.
    pub fn cancel_recovery(env: Env) -> Result<(), Error> {
        this(&env).require_auth();
        let pending: PendingRecovery = env
            .storage()
            .instance()
            .get(&DataKey::Pending)
            .ok_or(Error::NoPendingRecovery)?;
        env.storage().instance().remove(&DataKey::Pending);
        RecoveryCancelled {
            new_primary: pending.new_primary,
        }
        .publish(&env);
        bump(&env);
        Ok(())
    }

    // ---- recovery (authorized by the ML-DSA-65 key, or by the primary) ----

    /// Start a recovery that makes `new_primary` the primary after the delay.
    /// Starting again replaces any pending recovery and restarts the clock.
    pub fn start_recovery(env: Env, new_primary: Address) -> Result<PendingRecovery, Error> {
        this(&env).require_auth();
        if new_primary == this(&env) {
            return Err(Error::SelfPrimary);
        }
        let delay: u64 = env
            .storage()
            .instance()
            .get(&DataKey::RecoveryDelay)
            .unwrap_or(0);
        let ready_at = env.ledger().timestamp().saturating_add(delay);
        let pending = PendingRecovery {
            new_primary: new_primary.clone(),
            ready_at,
        };
        env.storage().instance().set(&DataKey::Pending, &pending);
        RecoveryStarted {
            new_primary,
            ready_at,
        }
        .publish(&env);
        bump(&env);
        Ok(pending)
    }

    /// Finish a pending recovery once its delay has passed.
    pub fn finish_recovery(env: Env) -> Result<Address, Error> {
        this(&env).require_auth();
        let pending: PendingRecovery = env
            .storage()
            .instance()
            .get(&DataKey::Pending)
            .ok_or(Error::NoPendingRecovery)?;
        if env.ledger().timestamp() < pending.ready_at {
            return Err(Error::RecoveryNotReady);
        }
        let s = env.storage().instance();
        s.remove(&DataKey::Pending);
        s.set(&DataKey::Primary, &pending.new_primary);
        RecoveryFinished {
            new_primary: pending.new_primary.clone(),
        }
        .publish(&env);
        PrimaryChanged {
            new_primary: pending.new_primary.clone(),
        }
        .publish(&env);
        bump(&env);
        Ok(pending.new_primary)
    }

    // ---- upkeep ----

    /// Permissionless TTL upkeep: keeps the guardian's instance (primary,
    /// recovery key, pending recovery) and code alive while it sits idle, so
    /// a recovery years later never starts by restoring archived state.
    pub fn extend_ttl(env: Env) {
        bump(&env);
    }

    // ---- views ----

    pub fn primary(env: Env) -> Address {
        get_primary(&env)
    }

    pub fn recovery_key(env: Env) -> BytesN<1952> {
        env.storage()
            .instance()
            .get(&DataKey::RecoveryKey)
            .expect("recovery key is set in the constructor")
    }

    pub fn recovery_delay(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::RecoveryDelay)
            .unwrap_or(0)
    }

    pub fn pending_recovery(env: Env) -> Option<PendingRecovery> {
        env.storage().instance().get(&DataKey::Pending)
    }
}

fn recovery_may_authorize(env: &Env, contexts: &Vec<Context>) -> bool {
    if contexts.is_empty() {
        return false;
    }
    let start: Symbol = Symbol::new(env, "start_recovery");
    let finish: Symbol = Symbol::new(env, "finish_recovery");
    let me = this(env);
    contexts.iter().all(|ctx| match ctx {
        Context::Contract(c) => c.contract == me && (c.fn_name == start || c.fn_name == finish),
        _ => false,
    })
}

#[contractimpl]
impl CustomAccountInterface for Guardian {
    type Signature = GuardianSig;
    type Error = Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: GuardianSig,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        match signature {
            GuardianSig::Primary => {
                // Delegates are unsanitized user input: require exactly the primary.
                let delegates = env.custom_account().get_delegated_signers();
                let primary = get_primary(&env);
                if delegates.len() != 1 || delegates.get_unchecked(0) != primary {
                    return Err(Error::BadDelegates);
                }
                env.custom_account().delegate_auth(&primary);
                Ok(())
            }
            GuardianSig::Recovery(sig) => {
                if !recovery_may_authorize(&env, &auth_contexts) {
                    return Err(Error::RecoveryNotAllowed);
                }
                let key: BytesN<1952> = env
                    .storage()
                    .instance()
                    .get(&DataKey::RecoveryKey)
                    .expect("recovery key is set in the constructor");
                let msg: Bytes = signature_payload.to_bytes().into();
                let ctx = Bytes::from_slice(&env, RECOVERY_CONTEXT);
                // Traps (Error(Crypto, InvalidInput)) on a bad signature.
                env.crypto().ml_dsa_65_verify(&key, &msg, &sig, &ctx);
                Ok(())
            }
        }
    }
}
