import { Buffer } from 'buffer'
// web3.js v1 uses a global Buffer in the browser.
globalThis.Buffer ??= Buffer
