use soroban_sdk::{contracttype, Address, String, Vec};

/// Where a slice of a deposit goes.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Dest {
    /// Another sub-account of the same vault (internal credit, its rules do not run: no loops).
    Sub(u64),
    /// Any Stellar address. Paid with `try_transfer`; on failure it becomes a claim.
    External(Address),
}

/// Send `bps` of each deposit to `dest`. `token: None` matches every token.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Split {
    pub token: Option<Address>,
    pub bps: u32,
    pub dest: Dest,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Share {
    pub to: Address,
    pub bps: u32,
}

/// Split each deposit between several addresses.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Beneficiaries {
    pub token: Option<Address>,
    pub shares: Vec<Share>,
}

/// Lock `bps` of what remains after splits until `release_at` (ledger timestamp, seconds).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TimeLock {
    pub token: Option<Address>,
    pub bps: u32,
    pub release_at: u64,
}

/// After crediting, move anything above `threshold` (free balance) to `dest`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SweepOver {
    pub token: Option<Address>,
    pub threshold: i128,
    pub dest: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Rule {
    Split(Split),
    Beneficiaries(Beneficiaries),
    TimeLock(TimeLock),
    SweepOver(SweepOver),
}

/// Who may change a sub-account's rules and policy.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Controller {
    /// The vault admin (e.g. a payroll operator).
    Admin,
    /// The sub-account owner (e.g. a savings-app user).
    Owner,
}

/// Withdrawal limits for a sub-account (enforced by `withdraw`). 0 = no limit.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendPolicy {
    pub per_tx_max: i128,
    pub period_max: i128,
    pub period_secs: u64,
    /// Empty = any destination.
    pub allowed_dests: Vec<Address>,
}

/// Spending so far in the current policy window for one (sub, token).
/// The window starts at the first withdrawal after the previous one expired.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendWindow {
    pub start: u64,
    pub spent: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubAccount {
    pub owner: Address,
    pub label: String,
    pub controller: Controller,
    pub frozen: bool,
    pub rules: Vec<Rule>,
    pub policy: SpendPolicy,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Tranche {
    pub release_at: u64,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Balance {
    pub free: i128,
    pub locked: Vec<Tranche>,
}

/// One arrived payment, as reported by a keeper from the chain's SAC
/// `transfer` event (`to_muxed_id` = `sub_id`).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposit {
    /// RPC event id `<toid>-<index>` packed as `(toid << 32) | index`. Strictly increasing.
    pub event_id: u128,
    pub token: Address,
    pub sub_id: u64,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub keepers: Vec<Address>,
    pub next_sub_id: u64,
    pub cursor: u128,
    pub paused: bool,
    pub tokens: Vec<Address>,
}

/// A payment the keeper moved the cursor past without crediting it (see
/// `Vault::quarantine`). Nothing was credited; the admin releases or drops it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuarantineEntry {
    pub token: Address,
    pub sub_id: u64,
    /// The amount the keeper reported (from the SAC `transfer` event).
    pub amount: i128,
    /// The vault error code `credit` failed with (0 = a host error, such as a trap).
    pub reason: u32,
}
