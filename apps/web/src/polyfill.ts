// Must be the first import: the SDK and stellar-sdk expect Node's Buffer.
import { Buffer } from 'buffer';
(globalThis as unknown as { Buffer: typeof Buffer }).Buffer ??= Buffer;
