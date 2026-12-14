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
