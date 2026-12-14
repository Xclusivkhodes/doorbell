import { rpc } from '@stellar/stellar-sdk';
import { TESTNET, xlmSac, usdcSac } from '@doorbell/sdk';

export const NET = TESTNET;
export const server = new rpc.Server(NET.rpcUrl);

export interface TokenInfo { symbol: string; id: string; decimals: number }
export const TOKENS: TokenInfo[] = [
  { symbol: 'XLM', id: xlmSac(), decimals: 7 },
  { symbol: 'USDC', id: usdcSac(), decimals: 7 },
];
export const tokenById = (id: string): TokenInfo =>
  TOKENS.find((t) => t.id === id) ?? { symbol: id.slice(0, 4) + '…' + id.slice(-4), id, decimals: 7 };
export const tokenBySymbol = (s: string): TokenInfo => TOKENS.find((t) => t.symbol === s)!;

export const expertTx = (hash: string) => NET.explorer + '/tx/' + hash;
export const expertContract = (id: string) => NET.explorer + '/contract/' + id;
export const expertAccount = (id: string) => NET.explorer + '/account/' + id;
export const expertLedger = (seq: number) => NET.explorer + '/ledger/' + seq;

/** Release on-chain wasm the dashboard deploys from (artifacts/SHA256SUMS). */
export const WASM = {
  guardian: '1e3c702869bd40509c7019ca934b74b32afec913b6f2fb870e4138283f3b7f10',
  vault: 'd83a9b5b080fea5eb1bfb580f2784a4c0200cfa69d9c64628c4d6478275d3941',
};
