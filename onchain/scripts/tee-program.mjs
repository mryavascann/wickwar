// Read-only: compare the WickWar program bytes a TEE (or any RPC) holds with a local file.
// Usage: node scripts/tee-program.mjs <rpc> <file.so> [--tee] (exit 0: match, 2: different, 1: unavailable)
// Default: L1 ProgramData. With --tee: the executable account on the TEE.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PROGRAM_DATA_ADDRESS = '4K3oC2M3T5CNFMEx9EAhGEBvavph3uVw2g55Ukn96pRW';
const PROGRAM_DATA_HEADER_SIZE = 45;
const LOADER_V4 = 'LoaderV411111111111111111111111111111111111';

export function programMatches(data, binary) {
  const prefix = data.subarray(PROGRAM_DATA_HEADER_SIZE, PROGRAM_DATA_HEADER_SIZE + binary.length);
  return binary.length > 0 && Buffer.compare(prefix, binary) === 0;
}

export function teeProgramMatches({ owner, data }, binary) {
  // Both mainnet and devnet TEEs expose raw ELF starting at byte 0.
  return String(owner) === LOADER_V4 && binary.length > 0 &&
    Buffer.compare(data.subarray(0, binary.length), binary) === 0;
}

export async function runProgram([rpc, file, flag, ...extra], {
  request = fetch, read = readFileSync, log = console.log,
} = {}) {
  if (!rpc || !file || (flag !== undefined && flag !== '--tee') || extra.length) return 1;
  const tee = flag === '--tee';
  const address = tee ? (await import('./e2e.mjs')).PROGRAM : PROGRAM_DATA_ADDRESS;
  const body = { jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [address, { encoding: 'base64' }] };
  const response = await request(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const { result } = await response.json();
  if (!result?.value) {
    log('no account');
    return 1;
  }
  const data = Buffer.from(result.value.data[0], 'base64');
  const binary = read(file);
  const same = tee ? teeProgramMatches({ owner: result.value.owner, data }, binary) : programMatches(data, binary);
  log(new Date().toISOString(), 'slot', result.context.slot, 'bytes', data.length, same ? 'MATCH' : 'DIFFERENT');
  return same ? 0 : 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runProgram(process.argv.slice(2));
  } catch {
    console.error('Program account or local program could not be read');
    process.exitCode = 1;
  }
}
