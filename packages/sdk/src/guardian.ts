// Client side of the doorbell-guardian account contract.
import {
  Address,
  Keypair,
  Operation,
  authorizeEntry,
  buildWithDelegatesEntry,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { Authorizer, Chain, Tamper, TxResult } from './chain.ts';
import { flipBit, signRecovery } from './pq.ts';

/** `GuardianSig::Primary` as the contract's `#[contracttype]` enum encodes it. */
export const primarySigScVal = (): xdr.ScVal => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Primary')]);

/** `GuardianSig::Recovery(BytesN<3309>)`. */
export const recoverySigScVal = (sig: Uint8Array): xdr.ScVal =>
  xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Recovery'), xdr.ScVal.scvBytes(Buffer.from(sig))]);

const credentialAddress = (e: xdr.SorobanAuthorizationEntry): string | undefined => {
  const c = e.credentials;
  switch (c.type) {
    case 'sorobanCredentialsAddress':
      return Address.fromScAddress(c.address.address).toString();
    case 'sorobanCredentialsAddressV2':
      return Address.fromScAddress(c.addressV2.address).toString();
    case 'sorobanCredentialsAddressWithDelegates':
      return Address.fromScAddress(c.addressWithDelegates.addressCredentials.address).toString();
    default:
      return undefined;
  }
};

/**
 * Authorizer for the guardian's primary path (CAP-71): the guardian entry
 * carries `GuardianSig::Primary` and exactly one delegate, the primary G key,
 * which signs the shared, address-bound payload.
 */
export function primaryAuthorizer(chain: Chain, guardianId: string, primary: Keypair): Authorizer {
  return async (entries, validUntil) =>
    Promise.all(
      entries.map(async (entry) => {
        if (credentialAddress(entry) !== guardianId) return entry;
        const withDelegates = buildWithDelegatesEntry({
          entry,
          validUntilLedgerSeq: validUntil,
          delegates: [{ address: primary.publicKey() }],
          signature: primarySigScVal(),
        });
        return authorizeEntry(withDelegates, primary, validUntil, chain.passphrase, primary.publicKey());
      }),
    );
}

/**
 * Authorizer for the ML-DSA-65 recovery path (CAP-87). With `forge`, one bit
 * of the signature is flipped after signing (used to prove forgeries fail).
 */
export function recoveryAuthorizer(
  chain: Chain,
  guardianId: string,
  secretKey: Uint8Array,
  opts: { forge?: boolean; sign?: (payload: Uint8Array) => Uint8Array } = {},
): Authorizer {
  return async (entries, validUntil) =>
    Promise.all(
      entries.map(async (entry) => {
        if (credentialAddress(entry) !== guardianId) return entry;
        return authorizeEntry(
          entry,
          async (_preimage, payload) => {
            const sig = opts.sign ? opts.sign(payload) : signRecovery(payload, secretKey);
            return { signatureScVal: recoverySigScVal(opts.forge ? flipBit(sig) : sig) };
          },
          validUntil,
          chain.passphrase,
        );
      }),
    );
}

/**
 * A {@link Tamper} that swaps the honest recovery signature for a forged one
 * over the same payload, keeping the honest simulation's resources so the
 * transaction is applied and rejected on-chain.
 */
export function forgeRecoverySignature(chain: Chain, guardianId: string, secretKey: Uint8Array): Tamper {
  return (_signed, unsigned, validUntil) =>
    recoveryAuthorizer(chain, guardianId, secretKey, { forge: true })(unsigned, validUntil);
}

export const guardianCall = (guardianId: string, fn: string, args: xdr.ScVal[] = []): xdr.Operation =>
  Operation.invokeContractFunction({ contract: guardianId, function: fn, args });

export const guardianConstructorArgs = (
  primary: string,
  recoveryPublicKey: Uint8Array,
  delaySecs: bigint,
): xdr.ScVal[] => [
  Address.fromString(primary).toScVal(),
  xdr.ScVal.scvBytes(Buffer.from(recoveryPublicKey)),
  nativeToScVal(delaySecs, { type: 'u64' }),
];

/** Read-only call (simulation) returning the native value. */
export async function guardianView(chain: Chain, guardianId: string, fn: string): Promise<unknown> {
  const sim = await chain.simulateOp(guardianCall(guardianId, fn));
  return sim === undefined ? undefined : scValToNative(sim);
}

export type { TxResult };
