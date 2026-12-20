import { rpc } from '@stellar/stellar-sdk';
import { TESTNET, xlmSac, usdcSac } from '@doorbell/sdk';

export const NET = TESTNET;
export const server = new rpc.Server(NET.rpcUrl);

export interface TokenInfo { symbol: string; id: string; decimals: number }
export const TOKENS: TokenInfo[] = [
  { symbol: 'XLM', id: xlmSac(), decimals: 7 },
  { symbol: 'USDC', id: usdcSac(), decimals: 7 },
];
/** Other allow-listed tokens (e.g. a drill asset), named from their SAC symbol() on first read. */
const EXTRA = new Map<string, TokenInfo>();
export const registerToken = (id: string, symbol: string, decimals = 7) => EXTRA.set(id, { id, symbol, decimals });
export const tokenById = (id: string): TokenInfo =>
  TOKENS.find((t) => t.id === id) ?? EXTRA.get(id) ?? { symbol: id.slice(0, 4) + '…' + id.slice(-4), id, decimals: 7 };
/** Display label; when two allow-listed tokens share a symbol (e.g. two drill assets), add the contract's last 4 characters. */
export function tokenLabel(id: string, all: readonly string[]): string {
  const sym = tokenById(id).symbol;
  const dup = all.filter((x) => tokenById(x).symbol === sym).length > 1;
  return dup ? sym + '·' + id.slice(-4) : sym;
}
export const tokenBySymbol = (s: string): TokenInfo => TOKENS.find((t) => t.symbol === s)!;

export const expertTx = (hash: string) => NET.explorer + '/tx/' + hash;
export const expertContract = (id: string) => NET.explorer + '/contract/' + id;
export const expertAccount = (id: string) => NET.explorer + '/account/' + id;
export const expertLedger = (seq: number) => NET.explorer + '/ledger/' + seq;

/** Release on-chain wasm the dashboard deploys from (artifacts/SHA256SUMS). */
export const WASM = {
  guardian: '467739e5be187e6fefb1c13165f857bf635b888f3e452da1fa99759cfa3de275',
  vault: 'e6b8829a6b30bc16f53f09ee73d8bebdcd05da0eb80cc013098b2a08800b83c6',
};
