// Read-only: count WickWar rooms and choices on mainnet, owned by the program or delegated.
const RPC = process.argv[2] ?? 'https://api.mainnet-beta.solana.com';
const PROGRAM = 'B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ';
const DELEGATION = 'DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b) break; s = '1' + s; }
  return s;
}
const ROOM = b58([156,199,67,27,222,23,185,94]);
const CHOICE = b58([220,136,1,221,134,178,41,92]);
async function gpa(owner, size, disc) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'getProgramAccounts', params: [owner, { encoding: 'base64',
      dataSlice: { offset: 224, length: 1 },
      filters: [{ dataSize: size }, { memcmp: { offset: 0, bytes: disc } }] }] }) });
  const json = await res.json();
  if (json.error) throw Error(owner.slice(0, 4) + ' ' + size + ': ' + json.error.message);
  return json.result.map(a => ({ address: a.pubkey, phase: size === 1134 ? Buffer.from(a.account.data[0], 'base64')[0] : undefined }));
}
const rows = {
  rooms: await gpa(PROGRAM, 1134, ROOM),
  choices: await gpa(PROGRAM, 44, CHOICE),
  delegatedRooms: await gpa(DELEGATION, 1134, ROOM),
  delegatedChoices: await gpa(DELEGATION, 44, CHOICE),
};
for (const [k, v] of Object.entries(rows)) console.log(k, v.length, v.map(r => r.address.slice(0, 6) + (r.phase !== undefined ? ' phase ' + r.phase : '')).join(', '));
const open = Object.values(rows).reduce((n, v) => n + v.length, 0);
console.log(open ? 'OPEN ACCOUNTS: do not upgrade' : 'CLEAR: 0 rooms, 0 choices, 0 delegated');
process.exitCode = open ? 1 : 0;
