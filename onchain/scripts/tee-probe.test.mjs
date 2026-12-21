import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_IDENTITY, parseProbeArgs, runProbe } from "./tee-probe.mjs";
import * as program from "./tee-program.mjs";
import { PublicKey } from "@solana/web3.js";

const endpoint = "https://mainnet-tee.magicblock.app";
const so = "release.so";
const programData = "4K3oC2M3T5CNFMEx9EAhGEBvavph3uVw2g55Ukn96pRW";
const programAddress = "B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ";
const loader = new PublicKey("LoaderV411111111111111111111111111111111111");
const binary = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const matchingData = Buffer.concat([Buffer.alloc(45), binary, Buffer.alloc(32)]);
const matchingCode = { owner: loader, data: binary };
const secret = "must-not-print-token";

function fixture({
  publicCodes = [102, 102, 102], authCodes = publicCodes, identities = [],
  publicData = [], authData = [], publicCode = [], authCode = [],
} = {}) {
  let time = 0;
  const events = [];
  const lines = [];
  const players = [];
  const rpc = (name, codes, accountData, executable) => ({
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111" }),
    async getAccountInfo(address) {
      if (address.toBase58() === programAddress) {
        events.push(`${name} TEE code`);
        const account = executable.length ? executable.shift() : matchingCode;
        if (account === "throw") throw new Error(secret);
        return account;
      }
      assert.equal(address.toBase58(), programData);
      events.push(`${name} ProgramData`);
      const data = accountData.length ? accountData.shift() : matchingData;
      if (data === "throw") throw new Error(secret);
      return data && { data };
    },
    async simulateTransaction(tx, options) {
      assert.equal(options.sigVerify, false);
      assert.ok(tx.signatures.every(signature => signature.every(byte => byte === 0)));
      events.push(name);
      const code = codes.shift();
      if (code === "throw") throw new Error(secret);
      return { value: { err: { InstructionError: [0, { Custom: code, message: secret }] }, logs: [`Program log: AnchorError ${secret}`] } };
    },
  });
  const authenticated = rpc("auth", [...authCodes], [...authData], [...authCode]);
  return {
    events, lines, players,
    deps: {
      connection: rpc("public", [...publicCodes], [...publicData], [...publicCode]),
      read: async file => {
        assert.equal(file, so);
        return binary;
      },
      getIdentity: async () => {
        events.push(`identity@${time}`);
        return identities.shift() ?? DEFAULT_IDENTITY;
      },
      login: async (player, url, identity) => {
        assert.equal(url, endpoint);
        assert.equal(identity, DEFAULT_IDENTITY);
        players.push(player.publicKey.toBase58());
        return authenticated;
      },
      now: () => time,
      sleep: async ms => { time += ms; },
      log: (...parts) => lines.push(parts.join(" ")),
    },
  };
}

const options = { endpoint, ag: "mainnet", so, runs: 3, seconds: 10, auth: false, identity: DEFAULT_IDENTITY };

test("checks identity before every run and spaces first and last runs at least ten seconds apart", async () => {
  const { deps, events, lines } = fixture();
  assert.equal(await runProbe(options, deps), 0);
  assert.deepEqual(events.filter(event => !event.includes(" ")),
    ["identity@0", "public", "identity@5000", "public", "identity@10000", "public"]);
  assert.equal(events.filter(event => event === "public ProgramData").length, 3);
  assert.equal(events.filter(event => event === "public TEE code").length, 3);
  assert.match(lines[0], new RegExp(` run 1 err .* logs .* identity ${DEFAULT_IDENTITY} ProgramData MATCH TEE code MATCH$`));
  assert.ok(lines.every(line => !line.includes(secret)));
});

test("a mismatched identity skips that simulation and makes the run inconclusive", async () => {
  const otherIdentity = "11111111111111111111111111111111";
  const { deps, events, lines } = fixture({ identities: [DEFAULT_IDENTITY, otherIdentity, DEFAULT_IDENTITY] });
  assert.equal(await runProbe(options, deps), 1);
  assert.deepEqual(events.filter(event => !event.includes(" ")),
    ["identity@0", "public", "identity@5000", "identity@10000", "public"]);
  assert.equal(events.filter(event => event === "public ProgramData").length, 3);
  assert.equal(events.filter(event => event === "public TEE code").length, 3);
  assert.match(lines[1], new RegExp(`identity ${otherIdentity} ProgramData MATCH TEE code MATCH$`));
});

test("authenticated runs require agreement and login uses fresh keys", async () => {
  const old = fixture({ publicCodes: [3005, 3005, 3005] });
  assert.equal(await runProbe({ ...options, auth: true }, old.deps), 2);
  assert.equal(new Set(old.players).size, 3);
  assert.equal(old.events.filter(event => event === "auth").length, 3);
  assert.equal(old.events.filter(event => event === "auth ProgramData").length, 3);
  assert.equal(old.events.filter(event => event === "auth TEE code").length, 3);
  assert.ok(old.lines.slice(0, 3).every(line => /ProgramData MATCH TEE code MATCH.*auth ProgramData MATCH auth TEE code MATCH$/.test(line)));

  const mixed = fixture({ authCodes: [102, 3005, 102] });
  assert.equal(await runProbe({ ...options, auth: true }, mixed.deps), 3);
  assert.match(mixed.lines[1], /auth err .*3005/);
  assert.match(mixed.lines.at(-1), /simulation returned 3005/);
});

test("a public 3005 remains evidence if an account is unavailable", async () => {
  const { deps, lines } = fixture({ publicCodes: [3005, 3005, 3005], publicData: [null] });
  assert.equal(await runProbe(options, deps), 3);
  assert.match(lines.at(-1), /simulation returned 3005/);
});

test("an unexpected simulation code with matching accounts is inconclusive", async () => {
  const { deps, lines } = fixture({ publicCodes: [102, 7000, 102] });
  assert.equal(await runProbe(options, deps), 1);
  assert.match(lines.at(-1), /UNCLEAR/);
});

test("RPC and login exceptions are inconclusive and the output redacts the error body", async () => {
  const { deps, events, lines } = fixture({ publicCodes: ["throw", 102, 102] });
  deps.login = async () => { throw new Error(secret); };
  assert.equal(await runProbe({ ...options, auth: true }, deps), 1);
  assert.equal(events.filter(event => event === "public").length, 3);
  assert.equal(events.filter(event => event === "public ProgramData").length, 3);
  assert.ok(lines.every(line => !line.includes(secret)));
});

test("one ProgramData mismatch fails even when all simulations return 102 or 3005", async () => {
  const different = Buffer.from(matchingData);
  different[45] ^= 1;
  for (const [code, path] of [[102, "publicData"], [3005, "authData"]]) {
    const f = fixture({ publicCodes: [code, code, code], [path]: [matchingData, different, matchingData] });
    assert.equal(await runProbe({ ...options, auth: true }, f.deps), 3);
    assert.equal(f.events.filter(event => event.endsWith("ProgramData")).length, 6);
    assert.match(f.lines[1], path === "publicData" ? /identity .* ProgramData DIFFERENT.*auth ProgramData MATCH / :
      /identity .* ProgramData MATCH.*auth ProgramData DIFFERENT /);
    if (code === 102) assert.match(f.lines.at(-1), /account differs from --so/);
  }
});

test("missing and unreadable ProgramData make the probe inconclusive without leaking RPC details", async () => {
  const { deps, lines } = fixture({ publicData: [null, "throw", matchingData] });
  assert.equal(await runProbe(options, deps), 1);
  assert.ok(lines.slice(0, 2).every(line => /ProgramData UNAVAILABLE/.test(line)));
  assert.ok(lines.slice(0, 3).every(line => line.endsWith("TEE code MATCH")));
  assert.match(lines[2], /ProgramData MATCH TEE code MATCH$/);
  assert.ok(lines.every(line => !line.includes(secret)));
});

test("one wrong TEE executable or owner on either path invalidates 102 and 3005", async () => {
  const wrongByte = Buffer.from(binary);
  wrongByte[3] ^= 1;
  for (const bad of [
    { owner: loader, data: wrongByte }, { owner: loader, data: binary.subarray(0, 3) },
    { owner: loader, data: Buffer.concat([Buffer.alloc(1), binary]) },
    { owner: new PublicKey(programAddress), data: binary },
  ]) {
    for (const [code, path] of [[102, "publicCode"], [3005, "authCode"]]) {
      const f = fixture({ publicCodes: [code, code, code], [path]: [matchingCode, bad, matchingCode] });
      assert.equal(await runProbe({ ...options, auth: true }, f.deps), 3);
      assert.equal(f.events.filter(event => event.endsWith("TEE code")).length, 6);
      assert.equal(f.events.filter(event => event.endsWith("ProgramData")).length, 6);
      assert.match(f.lines[1], path === "publicCode" ? /ProgramData MATCH TEE code DIFFERENT/ :
        /auth ProgramData MATCH auth TEE code DIFFERENT/);
      assert.ok(f.lines.every(line => !line.includes(secret)));
    }
  }
});

test("a missing or unreadable TEE executable alone is inconclusive", async () => {
  const { deps, lines } = fixture({ publicCode: [null], authCode: ["throw"] });
  assert.equal(await runProbe({ ...options, auth: true }, deps), 1);
  assert.match(lines[0], /TEE code UNAVAILABLE.*auth TEE code UNAVAILABLE$/);
  assert.ok(lines.every(line => !line.includes(secret)));
});

test("a single zero-duration run compares from byte zero for exactly the file length without sleeping", async () => {
  const f = fixture({ publicCode: [{ owner: loader, data: Buffer.concat([binary, Buffer.alloc(16)]) }] });
  f.deps.sleep = () => assert.fail("unexpected sleep");
  const args = parseProbeArgs([endpoint, "--ag", "mainnet", "--so", so, "--runs", "1", "--sure", "0"]);
  assert.equal(await runProbe(args, f.deps), 0);
  assert.deepEqual(f.events, ["identity@0", "public", "public ProgramData", "public TEE code"]);
});

test("tee-program keeps the L1 default and --tee checks the raw LoaderV4 account", async () => {
  const queries = [];
  let owner = loader.toBase58();
  const deps = {
    read: () => binary, log: () => {},
    request: async (url, { body }) => {
      const { method, params: [address] } = JSON.parse(body);
      queries.push([url, method, address]);
      const bytes = address === programData ? matchingData : binary;
      const value = { owner, data: [bytes.toString("base64"), "base64"] };
      return { json: async () => ({ result: { context: { slot: 1 }, value } }) };
    },
  };
  assert.equal(await program.runProgram([endpoint, so], deps), 0);
  assert.equal(await program.runProgram([endpoint, so, "--tee"], deps), 0);
  owner = programAddress;
  assert.equal(await program.runProgram([endpoint, so, "--tee"], deps), 2);
  assert.deepEqual(queries, [programData, programAddress, programAddress].map(address => [endpoint, "getAccountInfo", address]));
});

test("an unreadable or empty local program fails before the first RPC call", async () => {
  const f = fixture();
  f.deps.read = async () => { throw new Error(secret); };
  await assert.rejects(runProbe(options, f.deps));
  f.deps.read = async () => Buffer.alloc(0);
  await assert.rejects(runProbe(options, f.deps));
  assert.deepEqual(f.events, []);
});

test("CLI uses the requested flags and rejects invalid counts and durations", () => {
  const required = ["--ag", "mainnet", "--so", so];
  assert.deepEqual(parseProbeArgs([endpoint, ...required]), { ...options, runs: 10, seconds: 120 });
  const identity = "11111111111111111111111111111111";
  assert.deepEqual(parseProbeArgs([endpoint, ...required, "--runs", "3", "--sure", "10", "--auth", "--identity", identity]),
    { ...options, auth: true, identity });
  for (const args of [["--runs", "0"], ["--runs", "1.5"], ["--sure", "-1"], ["--sure", "Infinity"]]) {
    assert.throws(() => parseProbeArgs([endpoint, ...required, ...args]));
  }
});

test("CLI accepts only the selected network's exact TEE URL with an optional trailing slash", () => {
  const devnet = "https://devnet-tee.magicblock.app";
  assert.equal(parseProbeArgs([endpoint + "/", "--ag", "mainnet", "--so", so]).endpoint, endpoint);
  assert.equal(parseProbeArgs([devnet + "/", "--ag", "devnet", "--so", so]).endpoint, devnet);
  for (const url of [devnet, "http://mainnet-tee.magicblock.app", endpoint + ":443",
    endpoint + "/rpc", endpoint + "?token=x", endpoint + "#hash",
    endpoint + ".example", "https://name@mainnet-tee.magicblock.app"]) {
    assert.throws(() => parseProbeArgs([url, "--ag", "mainnet", "--so", so]));
  }
  assert.throws(() => parseProbeArgs([endpoint, "--ag", "devnet", "--so", so]));
});

test("CLI requires one network and one .so file", () => {
  for (const args of [[], ["--ag", "mainnet"], ["--so", so], ["--ag", "testnet", "--so", so],
    ["--ag", "mainnet", "--so", ""], ["--ag", "mainnet", "--ag", "devnet", "--so", so],
    ["--ag", "mainnet", "--so", so, "--so", "other.so"]]) {
    assert.throws(() => parseProbeArgs([endpoint, ...args]));
  }
});

test("program comparison skips the 45-byte ProgramData header and ignores account padding", () => {
  const { programMatches } = program;
  const binary = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
  const header = Buffer.alloc(45);
  assert.equal(programMatches(Buffer.concat([header, binary, Buffer.alloc(32)]), binary), true);
  assert.equal(programMatches(Buffer.concat([header.subarray(1), binary]), binary), false);
  assert.equal(programMatches(Buffer.concat([header, Buffer.from([0]), binary]), binary), false);
  assert.equal(programMatches(Buffer.concat([header, binary.subarray(0, 3)]), binary), false);
});
