extern crate std;

use soroban_sdk::xdr::{
    InvokeContractArgs, ScAddress, ScVal, SorobanAddressCredentials,
    SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
    SorobanAuthorizedInvocation, SorobanCredentials, SorobanDelegateSignature, StringM, VecM,
};
use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    testutils::{Address as _, BytesN as _, Ledger},
    vec, Address, BytesN, Env, IntoVal, Symbol, TryFromVal, Val, Vec,
};

use crate::{Error, Guardian, GuardianClient, GuardianSig, PendingRecovery};

/// A stand-in primary signer: a contract account that approves everything.
/// It lets the tests exercise the guardian's delegation checks without
/// producing Ed25519 signatures by hand. The live testnet gate (G1) uses a
/// real G-account primary instead.
#[contract]
pub struct ApproveAll;

#[contractimpl]
impl CustomAccountInterface for ApproveAll {
    type Signature = ();
    type Error = Error;
    fn __check_auth(_e: Env, _p: Hash<32>, _s: (), _c: Vec<Context>) -> Result<(), Error> {
        Ok(())
    }
}

struct Setup {
    env: Env,
    guardian: Address,
    primary: Address,
}

fn setup(delay: u64) -> Setup {
    let env = Env::default();
    let primary = env.register(ApproveAll, ());
    let key = BytesN::<1952>::random(&env);
    let guardian = env.register(Guardian, (primary.clone(), key, delay));
    Setup {
        env,
        guardian,
        primary,
    }
}

fn sig_scval(env: &Env, sig: &GuardianSig) -> ScVal {
    let v: Val = sig.clone().into_val(env);
    ScVal::try_from_val(env, &v).unwrap()
}

/// Authorize guardian.set_recovery_delay(secs) with a Primary signature and
/// the given delegates.
fn auth_set_delay(s: &Setup, delegates: std::vec::Vec<Address>, secs: u64) {
    let g: ScAddress = s.guardian.clone().into();
    let mut ds: std::vec::Vec<SorobanDelegateSignature> = delegates
        .into_iter()
        .map(|d| SorobanDelegateSignature {
            address: d.into(),
            signature: ScVal::Void,
            nested_delegates: VecM::default(),
        })
        .collect();
    ds.sort_by(|a, b| a.address.cmp(&b.address));
    s.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: g.clone(),
                    nonce: 1,
                    signature_expiration_ledger: 100,
                    signature: sig_scval(&s.env, &GuardianSig::Primary),
                },
                delegates: ds.try_into().unwrap(),
            },
        ),
        root_invocation: SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: g,
                function_name: StringM::try_from("set_recovery_delay").unwrap().into(),
                args: std::vec![ScVal::U64(secs)].try_into().unwrap(),
            }),
            sub_invocations: VecM::default(),
        },
    }]);
}

#[test]
fn primary_delegate_authorizes_admin_call() {
    let s = setup(120);
    let client = GuardianClient::new(&s.env, &s.guardian);
    auth_set_delay(&s, std::vec![s.primary.clone()], 60);
    client.set_recovery_delay(&60);
    assert_eq!(client.recovery_delay(), 60);
}

#[test]
fn unknown_delegate_is_rejected() {
    let s = setup(120);
    let other = s.env.register(ApproveAll, ());
    let client = GuardianClient::new(&s.env, &s.guardian);
    auth_set_delay(&s, std::vec![other], 60);
    assert!(client.try_set_recovery_delay(&60).is_err());
    assert_eq!(client.recovery_delay(), 120);
}

#[test]
fn empty_delegates_are_rejected() {
    let s = setup(120);
    let client = GuardianClient::new(&s.env, &s.guardian);
    auth_set_delay(&s, std::vec![], 60);
    assert!(client.try_set_recovery_delay(&60).is_err());
}

#[test]
fn extra_delegate_is_rejected() {
    let s = setup(120);
    let other = s.env.register(ApproveAll, ());
    let client = GuardianClient::new(&s.env, &s.guardian);
    auth_set_delay(&s, std::vec![s.primary.clone(), other], 60);
    assert!(client.try_set_recovery_delay(&60).is_err());
}

fn ctx(env: &Env, contract: &Address, f: &str, args: Vec<Val>) -> Context {
    Context::Contract(ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(env, f),
        args,
    })
}

fn check_recovery(
    s: &Setup,
    contexts: Vec<Context>,
) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
    let payload = BytesN::<32>::random(&s.env);
    let sig = GuardianSig::Recovery(BytesN::<3309>::random(&s.env));
    s.env.try_invoke_contract_check_auth::<Error>(
        &s.guardian,
        &payload,
        sig.into_val(&s.env),
        &contexts,
    )
}

#[test]
fn recovery_key_cannot_call_admin_functions() {
    let s = setup(120);
    let e = &s.env;
    for f in [
        "set_primary",
        "set_recovery_key",
        "set_recovery_delay",
        "cancel_recovery",
    ] {
        let r = check_recovery(&s, vec![e, ctx(e, &s.guardian, f, vec![e])]);
        assert_eq!(r, Err(Ok(Error::RecoveryNotAllowed)), "{f}");
    }
}

#[test]
fn recovery_key_cannot_touch_other_contracts() {
    let s = setup(120);
    let e = &s.env;
    let other = Address::generate(e);
    let r = check_recovery(&s, vec![e, ctx(e, &other, "start_recovery", vec![e])]);
    assert_eq!(r, Err(Ok(Error::RecoveryNotAllowed)));
    // A whitelisted call bundled with a forbidden one is rejected as a whole.
    let r = check_recovery(
        &s,
        vec![
            e,
            ctx(e, &s.guardian, "start_recovery", vec![e]),
            ctx(e, &s.guardian, "set_primary", vec![e]),
        ],
    );
    assert_eq!(r, Err(Ok(Error::RecoveryNotAllowed)));
}

#[test]
fn invalid_ml_dsa_signature_fails() {
    let s = setup(120);
    let e = &s.env;
    // Whitelisted context, but the signature is random bytes: the CAP-87 host
    // function rejects it.
    let r = check_recovery(&s, vec![e, ctx(e, &s.guardian, "start_recovery", vec![e])]);
    assert!(matches!(r, Err(Err(_))), "{r:?}");
}

#[test]
fn recovery_waits_for_delay_and_rotates_primary() {
    let s = setup(120);
    s.env.mock_all_auths();
    let client = GuardianClient::new(&s.env, &s.guardian);
    let new_primary = Address::generate(&s.env);
    s.env.ledger().set_timestamp(1_000);
    let p = client.start_recovery(&new_primary);
    assert_eq!(
        p,
        PendingRecovery {
            new_primary: new_primary.clone(),
            ready_at: 1_120
        }
    );
    assert_eq!(
        client.try_finish_recovery(),
        Err(Ok(Error::RecoveryNotReady))
    );
    s.env.ledger().set_timestamp(1_120);
    assert_eq!(client.finish_recovery(), new_primary);
    assert_eq!(client.primary(), new_primary);
    assert_eq!(client.pending_recovery(), None);
}

#[test]
fn primary_can_cancel_recovery() {
    let s = setup(120);
    s.env.mock_all_auths();
    let client = GuardianClient::new(&s.env, &s.guardian);
    assert_eq!(
        client.try_cancel_recovery(),
        Err(Ok(Error::NoPendingRecovery))
    );
    client.start_recovery(&Address::generate(&s.env));
    client.cancel_recovery();
    assert_eq!(client.pending_recovery(), None);
    assert_eq!(
        client.try_finish_recovery(),
        Err(Ok(Error::NoPendingRecovery))
    );
    assert_eq!(client.primary(), s.primary);
}

#[test]
fn guardian_cannot_be_its_own_primary() {
    let s = setup(120);
    s.env.mock_all_auths();
    let client = GuardianClient::new(&s.env, &s.guardian);
    assert_eq!(
        client.try_set_primary(&s.guardian),
        Err(Ok(Error::SelfPrimary))
    );
    assert_eq!(
        client.try_start_recovery(&s.guardian),
        Err(Ok(Error::SelfPrimary))
    );
}

#[test]
fn delay_is_bounded() {
    let s = setup(120);
    s.env.mock_all_auths();
    let client = GuardianClient::new(&s.env, &s.guardian);
    assert_eq!(
        client.try_set_recovery_delay(&(crate::MAX_RECOVERY_DELAY_SECS + 1)),
        Err(Ok(Error::DelayTooLong))
    );
}

// ---------------------------------------------------------------- D5: real ML-DSA-65 vectors
// Generated by scripts/gen-guardian-vectors.ts with @noble/post-quantum from a
// random seed that was discarded (only pk, payload and signatures are kept).

const PK: &[u8; 1952] = include_bytes!("vectors/pk.bin");
const PAYLOAD: &[u8; 32] = include_bytes!("vectors/payload.bin");
const SIG: &[u8; 3309] = include_bytes!("vectors/sig.bin");
const SIG_WRONG_CTX: &[u8; 3309] = include_bytes!("vectors/sig_wrong_ctx.bin");
const SIG_NO_CTX: &[u8; 3309] = include_bytes!("vectors/sig_no_ctx.bin");

fn setup_real(delay: u64) -> Setup {
    let env = Env::default();
    let primary = env.register(ApproveAll, ());
    let key = BytesN::<1952>::from_array(&env, PK);
    let guardian = env.register(Guardian, (primary.clone(), key, delay));
    Setup {
        env,
        guardian,
        primary,
    }
}

fn check_real(
    s: &Setup,
    payload: &[u8; 32],
    sig: &[u8; 3309],
    contexts: Vec<Context>,
) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
    let sig = GuardianSig::Recovery(BytesN::<3309>::from_array(&s.env, sig));
    s.env.try_invoke_contract_check_auth::<Error>(
        &s.guardian,
        &BytesN::<32>::from_array(&s.env, payload),
        sig.into_val(&s.env),
        &contexts,
    )
}

fn start_ctx(s: &Setup) -> Vec<Context> {
    let e = &s.env;
    let np = Address::generate(e);
    vec![
        e,
        ctx(e, &s.guardian, "start_recovery", vec![e, np.into_val(e)]),
    ]
}

#[test]
fn valid_ml_dsa_signature_authorizes_start_and_finish() {
    let s = setup_real(120);
    let e = &s.env;
    assert_eq!(check_real(&s, PAYLOAD, SIG, start_ctx(&s)), Ok(()));
    let fin = vec![e, ctx(e, &s.guardian, "finish_recovery", vec![e])];
    assert_eq!(check_real(&s, PAYLOAD, SIG, fin), Ok(()));
}

#[test]
fn forged_signature_is_rejected() {
    let s = setup_real(120);
    let mut forged = *SIG;
    forged[100] ^= 0x01;
    assert!(matches!(
        check_real(&s, PAYLOAD, &forged, start_ctx(&s)),
        Err(Err(_))
    ));
    // the real signature over a different payload
    let mut other = *PAYLOAD;
    other[0] ^= 0x80;
    assert!(matches!(
        check_real(&s, &other, SIG, start_ctx(&s)),
        Err(Err(_))
    ));
    // a guardian with a different recovery key rejects it too
    let s2 = setup(120);
    assert!(matches!(
        check_real(&s2, PAYLOAD, SIG, start_ctx(&s2)),
        Err(Err(_))
    ));
}

#[test]
fn wrong_context_signature_is_rejected() {
    let s = setup_real(120);
    assert!(matches!(
        check_real(&s, PAYLOAD, SIG_WRONG_CTX, start_ctx(&s)),
        Err(Err(_))
    ));
    assert!(matches!(
        check_real(&s, PAYLOAD, SIG_NO_CTX, start_ctx(&s)),
        Err(Err(_))
    ));
}

#[test]
fn valid_signature_cannot_call_non_whitelisted_functions() {
    let s = setup_real(120);
    let e = &s.env;
    for f in [
        "set_primary",
        "set_recovery_key",
        "set_recovery_delay",
        "cancel_recovery",
        "primary",
    ] {
        let r = check_real(&s, PAYLOAD, SIG, vec![e, ctx(e, &s.guardian, f, vec![e])]);
        assert_eq!(r, Err(Ok(Error::RecoveryNotAllowed)), "{f}");
    }
    // the vault (or any other contract), even with a whitelisted name
    let other = Address::generate(e);
    for f in ["start_recovery", "withdraw", "register_sub"] {
        let r = check_real(&s, PAYLOAD, SIG, vec![e, ctx(e, &other, f, vec![e])]);
        assert_eq!(r, Err(Ok(Error::RecoveryNotAllowed)), "{f}");
    }
    // no context at all
    let r = check_real(&s, PAYLOAD, SIG, Vec::new(e));
    assert_eq!(r, Err(Ok(Error::RecoveryNotAllowed)));
    // whitelisted + forbidden in one payload
    let mut both = start_ctx(&s);
    both.push_back(ctx(e, &s.guardian, "set_primary", vec![e]));
    assert_eq!(
        check_real(&s, PAYLOAD, SIG, both),
        Err(Ok(Error::RecoveryNotAllowed))
    );
}

#[test]
fn cancel_needs_the_guardian_itself() {
    let s = setup(120);
    let client = GuardianClient::new(&s.env, &s.guardian);
    s.env.mock_all_auths();
    client.start_recovery(&Address::generate(&s.env));
    // nobody signs: rejected and the recovery stays pending
    s.env.set_auths(&[]);
    assert!(client.try_cancel_recovery().is_err());
    assert!(client.pending_recovery().is_some());
    // the guardian's own auth (primary path) is what cancel requires
    s.env.mock_all_auths();
    client.cancel_recovery();
    let auths = s.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, s.guardian);
    assert_eq!(client.pending_recovery(), None);
}

#[test]
fn pending_recovery_keeps_its_delay_and_restarts_on_restart() {
    let s = setup(600);
    s.env.mock_all_auths();
    let client = GuardianClient::new(&s.env, &s.guardian);
    s.env.ledger().set_timestamp(10_000);
    let np = Address::generate(&s.env);
    client.start_recovery(&np);
    // lowering the delay afterwards does not shorten the pending recovery
    client.set_recovery_delay(&0);
    s.env.ledger().set_timestamp(10_599);
    assert_eq!(
        client.try_finish_recovery(),
        Err(Ok(Error::RecoveryNotReady))
    );
    // starting again replaces the target and restarts the clock (new delay 0)
    let np2 = Address::generate(&s.env);
    let p = client.start_recovery(&np2);
    assert_eq!(p.ready_at, 10_599);
    assert_eq!(client.finish_recovery(), np2);
}

#[test]
fn key_changes_by_primary_cancel_pending_recovery() {
    let s = setup(600);
    s.env.mock_all_auths();
    let client = GuardianClient::new(&s.env, &s.guardian);
    client.start_recovery(&Address::generate(&s.env));
    client.set_recovery_key(&BytesN::<1952>::random(&s.env));
    assert_eq!(client.pending_recovery(), None);
    client.start_recovery(&Address::generate(&s.env));
    let p2 = s.env.register(ApproveAll, ());
    client.set_primary(&p2);
    assert_eq!(client.pending_recovery(), None);
    assert_eq!(client.primary(), p2);
    assert_eq!(
        client.try_finish_recovery(),
        Err(Ok(Error::NoPendingRecovery))
    );
}

#[test]
fn anyone_can_extend_the_guardian_ttl() {
    use soroban_sdk::testutils::storage::Instance as _;
    let s = setup(60);
    let ttl = || {
        s.env
            .as_contract(&s.guardian, || s.env.storage().instance().get_ttl())
    };
    let full = ttl();
    let seq = s.env.ledger().sequence();
    s.env.ledger().set_sequence_number(seq + 2 * 17_280);
    assert!(ttl() < full);
    // No auths at all: the call is permissionless.
    s.env.set_auths(&[]);
    GuardianClient::new(&s.env, &s.guardian).extend_ttl();
    assert_eq!(ttl(), full);
}
