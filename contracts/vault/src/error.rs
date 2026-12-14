use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotKeeper = 1,
    Paused = 2,
    TokenNotAllowed = 3,
    InvalidAmount = 4,
    /// `event_id` is not above the cursor: already credited or out of order.
    Replay = 5,
    /// Crediting would promise more than the vault holds.
    Insolvent = 6,
    UnknownSub = 7,
    TooManyRules = 8,
    BpsOutOfRange = 9,
    BpsSumTooHigh = 10,
    BadReleaseTime = 11,
    BadThreshold = 12,
    BadDest = 13,
    BadShares = 14,
    LabelTooLong = 15,
    TooManyKeepers = 16,
    TooManyTokens = 17,
    /// `deposit` needs a W address of this vault that carries a sub-account id.
    NotMuxed = 18,
    Overflow = 19,
    BadBatch = 20,
    NothingToClaim = 21,
    BadPolicy = 22,
    BelowMinimum = 23,
    ExceedsSlack = 24,
    /// More than `MAX_ROUTES` payout/move legs per deposit (keeps one deposit
    /// well inside the per-tx event and footprint budgets).
    TooManyRoutes = 25,
    /// The sub-account is frozen by the admin (withdrawals blocked).
    Frozen = 26,
    /// The amount is above the policy's `per_tx_max`.
    ExceedsPerTx = 27,
    /// The withdrawal would exceed the policy's `period_max` for this window.
    ExceedsPeriod = 28,
    /// The destination is not on the policy's `allowed_dests` list.
    DestNotAllowed = 29,
    /// Not enough free (unlocked) balance.
    InsufficientFunds = 30,
    /// No quarantined payment with this event id.
    NotQuarantined = 31,
}
