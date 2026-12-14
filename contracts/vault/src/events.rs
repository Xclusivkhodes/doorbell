use soroban_sdk::{contractevent, Address, String};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubRegistered {
    #[topic]
    pub sub_id: u64,
    pub owner: Address,
    pub label: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RulesSet {
    #[topic]
    pub sub_id: u64,
    pub count: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenAllowed {
    #[topic]
    pub token: Address,
    pub min_credit: i128,
}

/// A deposit was attributed to a sub-account and its rules ran. One compact
/// event per deposit (the tx event budget is 16 KiB, so per-rule events would
/// cap batches at ~8 deposits). External payouts also show up as the token's
/// own `transfer` events.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Credited {
    #[topic]
    pub sub_id: u64,
    pub token: Address,
    pub amount: i128,
    /// RPC event id for keeper credits; 0 for atomic `deposit`.
    pub event_id: u128,
    /// Moved to other sub-accounts (see `moved`).
    pub to_subs: i128,
    /// Paid out to external addresses (splits, beneficiaries, sweeps).
    pub paid_out: i128,
    /// External payouts that failed and became claims.
    pub to_claims: i128,
    pub locked: i128,
    /// Added to this sub-account's free balance (after sweeps).
    pub kept: i128,
}

/// Internal move into another sub-account (so the receiver's timeline shows it).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Moved {
    #[topic]
    pub to_sub: u64,
    pub from_sub: u64,
    pub token: Address,
    pub amount: i128,
}

/// An external payout failed; the amount is claimable by `to`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayoutToClaim {
    #[topic]
    pub to: Address,
    pub token: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claimed {
    #[topic]
    pub to: Address,
    pub token: Address,
    pub amount: i128,
}

/// Funds for an unknown sub id went to the house account (id 0).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Unattributed {
    pub event_id: u128,
    pub sub_id: u64,
    pub token: Address,
    pub amount: i128,
}

/// Below `min_credit`: not credited (stays as slack); the cursor still advances.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DustSkipped {
    pub event_id: u128,
    pub token: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SlackClaimed {
    pub token: Address,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Frozen {
    #[topic]
    pub sub_id: u64,
    pub frozen: bool,
}

/// Money left a sub-account through `withdraw` (owner-authorized, within policy).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub sub_id: u64,
    pub token: Address,
    pub to: Address,
    /// Set when the destination was a muxed (M/W) address.
    pub to_muxed_id: Option<u64>,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicySet {
    #[topic]
    pub sub_id: u64,
    /// true when the new policy is at least as strict as the old one.
    pub tightened: bool,
}

/// The admin moved unattributed funds from the house account to a sub-account
/// (its rules ran, as for a late deposit; a `credited` event precedes this).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HouseAssigned {
    #[topic]
    pub to_sub: u64,
    pub token: Address,
    pub amount: i128,
}

/// The keeper moved the cursor past a payment `credit` could not process
/// (e.g. clawed back before it was credited). Nothing was credited.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quarantined {
    #[topic]
    pub sub_id: u64,
    pub event_id: u128,
    pub token: Address,
    pub amount: i128,
    pub reason: u32,
}

/// The admin credited a quarantined payment (possibly a smaller, corrected amount).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuarantineReleased {
    #[topic]
    pub sub_id: u64,
    pub event_id: u128,
    pub token: Address,
    pub amount: i128,
}

/// The admin dropped a quarantined payment. Whatever of it the vault still holds is slack.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuarantineDropped {
    pub event_id: u128,
}
