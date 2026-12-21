import { readFile, mkdir, writeFile } from "node:fs/promises";
import { parseArgs, isDeepStrictEqual } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import anchor from "@anchor-lang/core";
import { Connection, Keypair, PublicKey, SystemProgram, ComputeBudgetProgram, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { ACCOUNT_SIZE, unpackAccount, createBurnInstruction, createCloseAccountInstruction } from "@solana/spl-token";
import {
  PROGRAM, COINS, STAKE, IDL, RESULTS, addresses, periodAccounts, validatePlan, builder,
  checkDevnet, pairFunding, balances, send, teeLogin, decode, waitFor, canFinish,
  startInstruction, matchAccounts, privacyProbe, finishPrivileges, checkClosed, errorLabel, RATE_LIMIT, requireOk,
} from "./e2e.mjs";

// Net changes from before create, in raw units: A, B and pool, each BONK then PENGU.
export function payout(result) {
  const [a,b] = STAKE;
  const fee = n => Math.floor(n * 3 / 100);
  if (result === 1) return [0,b-fee(b),0,-b,0,fee(b)];
  if (result === 2) return [-a,0,a-fee(a),0,fee(a),0];
  requireOk(result === 3 || result === 4, "Unknown result");
  return Array(6).fill(0);
}

const programErrors = { 6001: "BadSigner", 6004: "Unavailable", 3012: "AccountNotInitialized" };
const rejectionLabels = new Set([...Object.values(programErrors), "AccountAlreadyInUse", "InsufficientFunds", "InvalidAccountData",
  "ProgramRejected"]);

export function compare(expected, observed) {
  return Object.keys(expected).filter(k => {
    if (["late","publicReadsChoiceA","publicReadsChoiceB"].includes(k)) return !expected[k].includes(observed[k]);
    if (k === "prefundStart" && expected[k] === "rejected")
      return !rejectionLabels.has(observed[k]) && !/^custom program error: 0x[0-9a-f]+$/i.test(observed[k]);
    return !isDeepStrictEqual(expected[k], observed[k]);
  });
}

const outcomes = { A: payout(1), B: payout(2), draw: payout(3) };
const cases = [
  ["Neither picks", { result: 3 }],
  ["Only A picks 1, 2, 3, 0", {}],
  ["A picks 1 then tries -3 after both deadlines", { late: ["Unavailable", "BadSigner"] }],
  ["A replaces 1 with 2", {}],
  ["A reuses 1 in round two", { burned: "Unavailable" }],
  ["B session signs for A's choice after A picks 1", { rival: "BadSigner" }],
  ["Host joins own room, B joins, C joins full room, expire", { self: "BadSigner", third: "AccountAlreadyInUse", result: 4, reason: 7 }],
  ["Host cancels then B joins", { cancelled: "AccountNotInitialized", rentReturned: true }],
  ["Only A ready, finish at join + 120s", { result: 1, ready: 1 }],
  ["Join without delegation, expire at join + 120s", { result: 4, reason: 7 }],
  ["B has vault rent minus one lamport, payer covers fees", { poor: "InsufficientFunds", unchanged: true }],
  ["A picks on L1 after DONE before settlement", { finished: "AccountNotInitialized", result: 3 }],
  ["Payer sends L1 lamports to choice A's seed-only address before start", { prefundStart: "accepted" }],
  ["Payer sends L1 lamports to the zero-seed crank address before start", { prefundStart: "accepted" }],
  ["After round 1 fund both picks, both permissions and the crank on L1, then check both pending picks publicly",
    { result: 3, funded: 5, publicReadsChoiceA: ["hidden","denied"], publicReadsChoiceB: ["hidden","denied"],
      privacyPassed: true, choicesClosed: true }],
  ["A player prefunds permission B for a seed it chose, starts with that seed, then starts again with a fresh seed",
    { result: 3, prefundStart: "rejected", freshStart: "accepted" }],
  ["In the last samples of the final round, before finalize, fund this match's choice A, permission A and crank on L1",
    { result: 3, funded: 3, fundedBeforeFinalize: true, choicesClosed: true }],
].map(([attempt, checks], i) => {
  const play = i < 6 || i >= 11;
  return { id: "S" + (i+1), attempt, play, expected: {
    ...checks, ...(play && { lines: "Replay auto_line for every unpicked seat, last valid pick otherwise; 3-4 rounds" }),
    delta: checks.result ? payout(checks.result) : play ? outcomes : payout(4),
    closed: true, swept: true,
  }};
});

// engine/src/rules.rs auto_line, using scores immediately before each round.
export function expectedLines(id, winners) {
  const score = [0,0], used = [new Set(), new Set()];
  return winners.map((winner, round) => {
    const lines = used.map((burned, seat) => {
      const factor = score[seat] < score[1-seat] ? 10 : score[seat] === score[1-seat] ? 5 : 2;
      const rank = d => {
        const n = Math.abs(d);
        return [10,6,4,2][n] * (10 + factor*n) * 10 + (d > 0 ? 4 : 0) - n;
      };
      let line = [-3,-2,-1,0,1,2,3].filter(d => !burned.has(d)).sort((a,b) => rank(b)-rank(a))[0];
      if (!seat && id === "S2") line = [1,2,3,0][round];
      if (!seat && !round && ["S3","S4","S5","S6"].includes(id)) line = id === "S4" ? 2 : 1;
      burned.add(line);
      return line;
    });
    if (winner) score[winner-1]++;
    return lines;
  });
}

// Replay the fixed BONK/PENGU thresholds from engine/src/rules.rs, not the reported winner.
export function replay(id, high, low) {
  const winners = [], lines = [], score = [0,0], sums = [0,0];
  const leader = ([a,b]) => a === b ? 0 : a > b ? 1 : 2;
  for (let i = 0; i < 4; i++) {
    const picks = expectedLines(id,[...winners,0])[i];
    lines.push(picks);
    const weights = picks.map((line,seat) => {
      const n = Math.abs(line);
      if (n && (line > 0 ? high[i] : -low[i]) < [138,263,443][n-1]) return 0;
      sums[seat] += n;
      return n+1;
    });
    const point = leader(weights);
    winners.push(point);
    if (point) score[point-1]++;
    if (i === 2 && leader(score)) break;
  }
  const result = leader(score) || leader(sums) || 3;
  return { lines, winners, result, delta: payout(result) };
}

export function windowClosed(game, slot, time) {
  return slot >= Number(game.startSlot)+800 && time >= Number(game.startTime)+8;
}

export function rejection(logs) {
  const text = logs?.join("\n") ?? "";
  if (/Transfer: insufficient lamports/i.test(text)) return "InsufficientFunds";
  if (/(?:Allocate|Create Account): .*already in use|account already initialized|instruction requires an uninitialized account/i.test(text))
    return "AccountAlreadyInUse";
  // The TEE refuses an instruction whose permission address already holds L1 lamports.
  if (/Error processing Instruction \d+: invalid account data for instruction/i.test(text)) return "InvalidAccountData";
  const number = text.match(/Error Number: (\d+)/)?.[1];
  const hex = text.match(/custom program error: 0x([0-9a-f]+)/i)?.[1];
  return programErrors[number ?? parseInt(hex,16)] ?? (hex ? "custom program error: 0x" + hex :
    text.includes("Program " + PROGRAM + " failed:") ? "ProgramRejected" : undefined);
}

export async function rejectionReason(error, client, logs = error?.logs) {
  if (!logs?.length) {
    try { logs = await error?.getLogs?.(client); }
    catch { /* A preflight failure may have no transaction to look up. */ }
  }
  return rejection(logs) ?? rejection([error?.message]);
}

export function shouldRetry({ passed, retried, errors }) {
  return !passed && !retried && errors.length > 0 && errors.every(label => label === RATE_LIMIT);
}

const budget = ComputeBudgetProgram.setComputeUnitLimit({ units: 800000 });
const clock = info => [Number(info.data.readBigUInt64LE()), Number(info.data.readBigInt64LE(32))];
const pair = [0,1];
function fresh(payer) {
  return [Keypair.generate(), Keypair.generate(), ...pair.map(i => COINS[i].mint), Keypair.generate(), Keypair.generate(), payer];
}

// web3.js retries 429s on RPC calls. Challenge/login use plain HTTP and
// teeLogin hides HTTP status codes, so retry the entire login with backoff.
async function login(player) {
  for (let attempt = 0; ; attempt++) {
    try { return await teeLogin(player); }
    catch (error) {
      if (attempt >= 3 || errorLabel(error) === "Unexpected TEE validator") throw error;
      await sleep(500 * 2**attempt);
    }
  }
}

// Addresses an outsider could derive from the room alone, as the first single-delegation program did.
const HYDRA_ID = new PublicKey("eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf");
export function predictable(room) {
  const find = (seeds, owner) => PublicKey.findProgramAddressSync(seeds, owner)[0];
  return {
    choiceA: find([Buffer.from("choice"), room.toBuffer(), Buffer.from([0])], new PublicKey(PROGRAM)),
    crank: find([Buffer.from("crank"), room.toBuffer(), Buffer.alloc(32)], HYDRA_ID),
  };
}

async function rentForEmptyAccount(rpc) {
  const lamports = await rpc.getMinimumBalanceForRentExemption(0);
  requireOk(Number.isSafeInteger(lamports) && lamports > 0, "Missing L1 rent");
  return lamports;
}

export async function prefundPermissionB(ix, c, rpc, tx) {
  // startInstruction calls prepareStart and binds the generated seed to c exactly once.
  const action = await startInstruction(ix, c);
  const lamports = await rentForEmptyAccount(rpc);
  await tx("prefund permission B " + c.permissionB, [
    SystemProgram.transfer({ fromPubkey: c.payer, toPubkey: c.permissionB, lamports }),
  ]);
  return action;
}

export async function fundMatchAccounts(readRoom, rpc, tx, { room, payer }, id = "S15") {
  const atDone = id === "S17";
  const state = await waitFor(async () => {
    const state = await readRoom();
    if (!state) return false;
    // Both seats auto-pick, so round four is the last. Switch to fast polling
    // near the end of the 40-sample candle, with time to sign before DONE.
    if (atDone) return (state.phase === 3 || (state.game.round === 3 && state.game.count[3] >= 28)) && state;
    requireOk(state.phase !== 3 && state.game.round <= 1, "Missed funding after round one");
    return state.game.round === 1 && state;
  }, atDone ? 220_000 : 90_000, atDone ? "last round" : "round one completion", atDone ? 1500 : 350);
  requireOk(state.crank && !state.crank.equals(PublicKey.default), "Missing live crank");
  const { choiceA, permissionA, choiceB, permissionB, crank } = matchAccounts(room, state.crank);
  const targets = Object.entries(atDone ? { choiceA, permissionA, crank } : { choiceA, permissionA, choiceB, permissionB, crank });
  const lamports = await rentForEmptyAccount(rpc);
  const signature = await tx(atDone ? "fund before finalize" : "fund after round 1",
    targets.map(([,toPubkey]) => SystemProgram.transfer({ fromPubkey: payer, toPubkey, lamports })));
  return targets.map(([account, address]) => ({ account, address: address.toBase58(), signature }));
}

// Hydra can finalize on the very next tick after DONE, faster than L1 confirms. Submit the
// already signed batch in the last samples of the final candle (about 1.5 s before DONE),
// then check the crank as soon as L1 processes it, before send() waits for confirmation.
export function doneFundingRpc(rpc, readRoom, crank, observed) {
  return {
    getLatestBlockhash: () => rpc.getLatestBlockhash(),
    getSignatureStatuses: signatures => rpc.getSignatureStatuses(signatures),
    async sendRawTransaction(raw, options) {
      await waitFor(async () => {
        const state = await readRoom();
        requireOk(state?.crank.equals(crank), "Missed DONE before finalize");
        return state.phase === 3 || (state.game.round === 3 && state.game.count[3] >= 37);
      }, 60_000, "TEE end of match", 100);
      const signature = await rpc.sendRawTransaction(raw, options);
      const status = await waitFor(async () => (await rpc.getSignatureStatuses([signature])).value[0],
        40_000, "L1 funding", 100);
      const state = await readRoom();
      observed.fundedPhase = state?.phase;
      observed.fundedBeforeFinalize = !status.err && [2,3].includes(state?.phase) && state.crank.equals(crank);
      return signature;
    },
  };
}

export async function checkPickPrivacy(program, c, players, anonymous, game, lines) {
  const sameSelection = state => state.phase === 1 && state.game.round === game.round &&
    String(state.game.startSlot) === String(game.startSlot) && String(state.game.startTime) === String(game.startTime);
  const roundOpen = async () => {
    const [room, info] = await players[0].getMultipleAccountsInfo([c.room, SYSVAR_CLOCK_PUBKEY]);
    const [slot, time] = clock(info);
    return sameSelection(decode(program, "room", room)) && slot >= Number(game.startSlot) &&
      time >= Number(game.startTime) && !windowClosed(game, slot, time);
  };
  const choices = [c.choiceA, c.choiceB];
  const own = async seat => decode(program, "choice", await players[seat].getAccountInfo(choices[seat]));
  const valid = (choice, seat) => choice.seat === seat && choice.player.equals(seat ? c.b : c.a) && choice.pending === lines[seat];
  // Run the e2e probe in both directions. Each probe calls its subject A.
  const [a,b] = await Promise.all(choices.map((address, seat) => privacyProbe({
    roundOpen,
    readOwner: () => own(seat),
    validPending: choice => valid(choice, seat),
    readRival: () => players[1-seat].getAccountInfo(address),
    readRivalOwn: async () => valid(await own(1-seat), 1-seat),
    readPublic: () => anonymous.getAccountInfo(address),
    readPublicRoom: async () => sameSelection(decode(program, "room", await anonymous.getAccountInfo(c.room))),
  })));
  return { publicReadsChoiceA: a.publicReadsChoiceA, publicReadsChoiceB: b.publicReadsChoiceA,
    privacyPassed: a.passed && b.passed };
}

export function checkMatchChoicesClosed(accounts) {
  // The TEE can fall back to a funded L1 system account after closure.
  checkClosed(accounts.map(info => info?.owner.equals(SystemProgram.programId) && !info.data.length ? null : info));
}

async function run(plan, payer, program, rpc) {
  const { id, play } = plan;
  const keys = fresh(payer);
  const [a,b,,,sa,sb] = keys;
  const c = addresses(keys);
  const third = id === "S7" ? Keypair.generate() : null;
  const extra = third && addresses([a,third,...keys.slice(2)]);
  const ix = builder(program,c);
  const observed = {}, expected = structuredClone(plan.expected);
  const row = { ...plan, resolved: expected, room: String(c.room), observed, signatures: [], errors: [], passed: false };
  const tx = (label, items, ...signers) => send(row,"L1",rpc,label,payer,items,...signers);
  const read = async client => {
    const info = await client.getAccountInfo(c.room);
    return info?.owner.equals(program.programId) ? decode(program,"room",info) : null;
  };
  let tee, guest, before, opened = false;
  const reject = async (name, submit, client = rpc) => {
    const index = row.signatures.length;
    try {
      await submit();
      observed[name] = "accepted";
    } catch (error) {
      const record = row.signatures[index];
      if (!record) throw error;
      let logs;
      if (record.status === "failed") {
        logs = (await client.getTransaction(record.signature, { commitment: "confirmed" }))?.meta?.logMessages;
      }
      const reason = await rejectionReason(error, client, logs);
      if (!reason) throw error;
      if (record.status === "signed") record.status = "preflight rejected";
      observed[name] = reason;
    }
  };

  const join = async (who = b, sourceB = c.bb) =>
    tx("join " + (who === a ? "A" : who === b ? "B" : "C"),
      [budget, await ix("join_room",[c.sessionB],{ b: who.publicKey, sourceB })], who);

  async function playRounds() {
    const pick = async (line, signer = sa, seat = 0) => {
      const action = await ix("choose",[line],{ signer: signer.publicKey, choice: seat ? c.choiceB : c.choiceA });
      return send(row,"TEE",seat ? guest : tee,"choose " + (seat ? "B " : "A ") + line,seat ? b : a,[action],signer);
    };
    const count = { S2: 4, S3: 1, S4: 1, S5: 2, S6: 1, S15: 3 }[id] ?? 0;
    // Allow a full round for L1 confirmation. Submit the same lines as auto_line.
    for (let round = id === "S15" ? 2 : 0; round < count; round++) {
      const game = await waitFor(async () => {
        const state = await read(tee);
        if (!state || state.phase === 3) return "done";
        if (state.phase !== 1 || state.game.round !== round) return false;
        const [slot,time] = clock(await tee.getAccountInfo(SYSVAR_CLOCK_PUBKEY));
        return slot >= Number(state.game.startSlot) && time >= Number(state.game.startTime) && state.game;
      }, 65000, "selection");
      if (game === "done") break;
      if (id === "S15") {
        const lines = expectedLines(id, [...game.winners.slice(0, round), 0])[round];
        await Promise.all([pick(lines[0]), pick(lines[1], sb, 1)]);
        const anonymous = new Connection(new URL(tee.rpcEndpoint).origin, "confirmed");
        Object.assign(observed, await checkPickPrivacy(program, c, [tee, guest], anonymous, game, lines));
        continue;
      }
      const checkOpen = async () => {
        const [slot,time] = clock(await tee.getAccountInfo(SYSVAR_CLOCK_PUBKEY));
        requireOk(!windowClosed(game,slot,time), "Rejection too close to selection deadline");
      };
      if (id === "S5" && round) {
        await reject("burned", () => pick(1), tee);
        await checkOpen();
        continue;
      }
      await pick([1,2,3,0][round]);
      if (id === "S4") await pick(2);
      if (id === "S6") {
        await reject("rival", () => pick(-3,sb), tee);
        await checkOpen();
      }
      if (id === "S3") {
        await waitFor(async () => {
          const [slot,time] = clock(await tee.getAccountInfo(SYSVAR_CLOCK_PUBKEY));
          observed.elapsed = { slots: slot-Number(game.startSlot), seconds: time-Number(game.startTime) };
          return windowClosed(game,slot,time);
        }, 25000, "both deadlines");
        requireOk((await read(tee))?.game.round === 0, "Missed late pick round");
        await reject("late", () => pick(-3), tee);
      }
    }
  }

  async function returnRoom() {
    let doneAt, sent = false;
    return waitFor(async () => {
      const restored = await read(rpc);
      if (restored) return restored;
      if (sent) return false;
      const state = await read(tee);
      if (!state) return false;
      const [,now] = clock(await tee.getAccountInfo(SYSVAR_CLOCK_PUBKEY));
      if (state.phase === 3) doneAt ??= Date.now();
      // The current state.rs uses 120s, while e2e's recovery waits 180s.
      if (state.phase === 12 ? now < Number(state.createdAt)+120 :
          !canFinish(state,now,Date.now()-doneAt)) return false;
      const accounts = matchAccounts(c.room,state.crank);
      const action = await ix("finish",[],{ payer: c.a, ...accounts });
      finishPrivileges(action,accounts,!state.crank.equals(PublicKey.default));
      await send(row,"TEE",tee,"finish",a,[budget,action]);
      sent = true;
      return false;
    }, 260000, "room return", 2200);
  }

  async function close(recovery) {
    const info = await rpc.getAccountInfo(c.room);
    if (!info && recovery) return;
    requireOk(info,"Missing room");
    let state = info.owner.equals(program.programId) ? decode(program,"room",info) : await returnRoom();
    if (state.phase === 10) {
      await tx("cancel_room",[await ix("cancel_room")],a);
      const after = await balances(rpc,c);
      observed.rentReturned = after.lamports[0] === before.lamports[0];
      observed.delta = changes(after,before.pools,after.pools);
      if (!recovery && id === "S8") await reject("cancelled",() => join());
      return;
    }
    if (state.phase === 11) {
      await waitFor(async () => clock(await rpc.getAccountInfo(SYSVAR_CLOCK_PUBKEY))[1] >= Number(state.createdAt)+120,
        165000,"join timeout",3000);
      await tx("expire",[await ix("expire")]);
      state = await read(rpc);
    }
    requireOk(state?.phase === 3,"Expected DONE");
    const g = state.game;
    Object.assign(observed, { result: g.result, reason: g.invalidReason, ready: state.ready });
    if (play) {
      observed.high = g.high;
      observed.low = g.low;
      observed.lines = g.lines.slice(0,g.round+1);
      observed.winners = g.winners.slice(0,g.round+1);
    }
    if (!recovery && id === "S12") {
      const action = await ix("choose",[3],{ signer: c.sessionA, choice: c.choiceA });
      await reject("finished", () => tx("choose after DONE",[action],sa));
    }
    Object.assign(c,periodAccounts(c,state.createdAt,g.result));
    const prior = await balances(rpc,c);
    await tx("settle",[budget,await ix("settle")]);
    const after = await balances(rpc,c);
    observed.delta = changes(after,prior.pools,after.pools);
  }

  function changes(after, pools, current) {
    const start = [...before.a,...before.b,...pools];
    return [...after.a,...after.b,...current].map((x,i) => Number(BigInt(x)-BigInt(start[i])));
  }

  const wallets = [[a,c.aa,c.ab],[b,c.ba,c.bb]];
  if (third) wallets.push([third,extra.bb]);
  async function sweep([owner,...atas]) {
    const [wallet,...infos] = await rpc.getMultipleAccountsInfo([owner.publicKey,...atas]);
    const items = [];
    // Only fresh test ATAs. Destroy faucet units to return the account deposits.
    for (const [i,info] of infos.entries()) {
      if (!info) continue;
      const { amount, mint } = unpackAccount(atas[i],info);
      requireOk(pair.some(index => COINS[index].mint.equals(mint)), "Unexpected test mint");
      if (amount) items.push(createBurnInstruction(atas[i],mint,owner.publicKey,amount));
      items.push(createCloseAccountInstruction(atas[i],c.payer,owner.publicKey));
    }
    if (wallet?.lamports) items.push(SystemProgram.transfer({
      fromPubkey: owner.publicKey, toPubkey: c.payer, lamports: wallet.lamports,
    }));
    if (items.length) await tx("return test funds",items,owner);
  }

  try {
    if (play || id === "S9") {
      tee = await login(a);
      if (play) guest = await login(b);
    }
    const rent = await rpc.getMinimumBalanceForRentExemption(ACCOUNT_SIZE);
    const roomRent = await rpc.getMinimumBalanceForRentExemption(program.account.room.size);
    // Room top-up (host share, crank, private rent) and a fee margin. Every
    // create needs the margin, even when the match never reaches the TEE.
    const amounts = [roomRent + rent + 3600000 + (third ? rent : 0),
      id === "S11" ? rent-1 : rent + (guest ? 1000000 : 0), rent];
    await tx("fund players",wallets.map(([owner],i) => SystemProgram.transfer({
      fromPubkey: c.payer, toPubkey: owner.publicKey, lamports: amounts[i],
    })));
    await tx("faucets",pairFunding(c,pair),a,b);
    if (third) {
      const funding = pairFunding(extra,pair);
      const self = pairFunding({ ...c,b: c.a,bb: c.ab },pair);
      await tx("fund C and host guest token accounts",[funding[3],funding[5],self[5]],third,a);
    }
    before = await balances(rpc,c);
    opened = true;
    await tx("create_room",[budget,await ix("create_room",[STAKE.map(n => new anchor.BN(n)),c.sessionA])],a);
    if (third) await reject("self",() => join(a,c.ab));
    if (id === "S11") {
      const prior = await balances(rpc,c);
      await reject("poor",() => join());
      const after = await balances(rpc,c);
      observed.unchanged = prior.lamports[1] === rent-1 && after.lamports[1] === rent-1 &&
        isDeepStrictEqual(prior.b,after.b) && (await read(rpc))?.phase === 10 && !(await rpc.getAccountInfo(c.vaultB));
    } else if (id !== "S8") await join();
    if (third) await reject("third",() => join(third,extra.bb));
    if (tee) {
      await tx("delegate_match",[budget,await ix("delegate_match")]);
      await waitFor(async () => (await read(tee))?.phase === 12,45000,"delegation");
      if (guest) await send(row,"TEE",guest,"ready B",b,[await ix("get_ready",[],{ signer: c.sessionB })],sb);
      await send(row,"TEE",tee,"ready A",a,[await ix("get_ready",[],{ signer: c.sessionA })],sa);
      if (play) {
        await waitFor(async () => (await read(tee))?.ready === 3,15000,"both ready");
        const start = async action =>
          send(row,"TEE",tee,"start_match",a,[budget,action ?? await startInstruction(ix,c)]);
        const target = { S13: predictable(c.room).choiceA, S14: predictable(c.room).crank }[id];
        if (target) {
          // Anyone can fund an address they can derive before the match starts.
          const lamports = await rentForEmptyAccount(rpc);
          await tx("prefund " + target.toBase58(),[SystemProgram.transfer({ fromPubkey: c.payer, toPubkey: target, lamports })]);
          await reject("prefundStart",start,tee);
          if (observed.prefundStart === "accepted") await playRounds();
        } else if (id === "S16") {
          const first = await prefundPermissionB(ix, c, rpc, tx);
          await reject("prefundStart", () => start(first), tee);
          if (observed.prefundStart !== "accepted") {
            await reject("freshStart", start, tee);
            if (observed.freshStart === "accepted") await playRounds();
          }
        } else {
          await start();
          if (id === "S15" || id === "S17") {
            const readRoom = () => read(tee);
            const client = id === "S17" ? doneFundingRpc(rpc, readRoom, c.crank, observed) : rpc;
            row.funding = await fundMatchAccounts(readRoom, rpc,
              (label, items) => send(row, "L1", client, label, payer, items), c, id);
            observed.funded = row.funding.length;
          }
          await playRounds();
        }
      }
    }
    await close(false);
    if (expected.choicesClosed) {
      checkMatchChoicesClosed(await Promise.all([tee.getAccountInfo(c.choiceA), guest.getAccountInfo(c.choiceB)]));
      observed.choicesClosed = true;
    }
  } catch (error) {
    row.errors.push(errorLabel(error));
  } finally {
    for (let attempt = 0; attempt < 3 && !observed.closed; attempt++) {
      try {
        if (opened && attempt) await close(true);
        checkClosed(await rpc.getMultipleAccountsInfo([c.room,c.vaultA,c.vaultB]));
        observed.closed = true;
      } catch (error) {
        if (attempt === 2) row.errors.push("Cleanup: " + errorLabel(error));
        else await sleep(1500);
      }
    }
    if (observed.closed) {
      for (const wallet of wallets) {
        for (let attempt = 0; attempt < 3; attempt++) {
          try { await sweep(wallet); break; }
          catch (error) {
            if (attempt === 2) row.errors.push("Sweep: " + errorLabel(error));
            else await sleep(1500);
          }
        }
      }
      try {
        const accounts = wallets.flatMap(([owner,...atas]) => [owner.publicKey,...atas]);
        observed.swept = (await rpc.getMultipleAccountsInfo(accounts)).every(info => !info?.lamports);
      } catch (error) { row.errors.push(errorLabel(error)); }
    }
  }
  if (play && observed.winners) {
    Object.assign(expected,replay(id,observed.high,observed.low));
    if (![3,4].includes(observed.lines.length) || ![1,2,3].includes(observed.result))
      row.errors.push("Incomplete or invalid game");
  }
  row.mismatches = compare(expected,observed);
  row.passed = !row.errors.length && !row.mismatches.length;
  return row;
}

async function save(base, rows) {
  const lines = ["# WickWar devnet scenarios", "",
    "Net raw token changes: A BONK/PENGU, B BONK/PENGU, pool BONK/PENGU. Results: 1 A, 2 B, 3 draw, 4 invalid.",
    "Preflight rejections have a local signature only. TEE links may require login."];
  for (const { id,attempt,passed,signatures,...details } of rows) {
    lines.push("", "## " + id + (passed ? " PASS" : " FAIL"), attempt, "",
      "```json", JSON.stringify(details,null,2), "```", "");
    for (const s of signatures) lines.push("- " + s.label + " (" + s.chain + ", " + s.status + ") " +
      (["signed","preflight rejected"].includes(s.status) ? s.signature : "[" + s.signature + "](" + s.link + ")"));
  }
  await writeFile(new URL(base+".json",RESULTS),JSON.stringify(rows,null,2)+"\n");
  await writeFile(new URL(base+".md",RESULTS),lines.join("\n")+"\n");
}

export async function main(args) {
  const { values } = parseArgs({ args, options: {
    payer: { type: "string" }, program: { type: "string" }, only: { type: "string" }, kuru: { type: "boolean" },
  }});
  requireOk((values.program ?? (values.kuru && PROGRAM)) === PROGRAM,"Expected WickWar devnet --program");
  const selected = values.only === undefined ? cases : values.only.split(",").map(id => cases.find(p => p.id === id));
  requireOk(selected.every(Boolean),"Unknown scenario");
  if (values.kuru) return selected;
  requireOk(values.payer,"Missing --payer");
  let payer;
  try {
    const bytes = JSON.parse(await readFile(values.payer,"utf8"));
    requireOk(Array.isArray(bytes) && bytes.length === 64 &&
      bytes.every(b => Number.isInteger(b) && b >= 0 && b <= 255),"Invalid keypair");
    payer = Keypair.fromSecretKey(Uint8Array.from(bytes));
  } catch { requireOk(false,"Cannot load --payer"); }
  const program = await validatePlan({ accounts: addresses(fresh(payer)), stake: STAKE, pair },
    JSON.parse(await readFile(IDL,"utf8")));
  const rpc = program.provider.connection;
  await checkDevnet(rpc);
  requireOk((await rpc.getAccountInfo(program.programId))?.executable,"Missing program");
  const base = "scenarios-" + new Date().toISOString().replaceAll(":","-");
  await mkdir(RESULTS,{ recursive: true });
  console.log("results/" + base + ".{json,md}");
  const rows = [];
  for (const plan of selected) {
    if (rows.length) await sleep(3000);
    console.log("Running",plan.id);
    const attempt = async () => {
      try { return await run(plan,payer,program,rpc); }
      catch (error) { return { ...plan, observed: {}, signatures: [], errors: [errorLabel(error)], passed: false }; }
    };
    let row = await attempt();
    if (shouldRetry(row)) {
      console.log(plan.id, RATE_LIMIT, "retrying in 30s");
      await sleep(30_000);
      row = { ...await attempt(), retried: true };
    }
    rows.push(row);
    await save(base,rows);
    console.log(plan.id, rows.at(-1).passed ? "PASS" : "FAIL");
  }
  if (rows.some(row => !row.passed)) process.exitCode = 1;
}

if (import.meta.main) main(process.argv.slice(2)).then(plan => {
  if (plan) console.log(JSON.stringify(plan,null,2));
}).catch(error => {
  console.error(errorLabel(error));
  process.exitCode = 1;
});

