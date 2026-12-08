"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const test=require("node:test");
const {Wallet}=require("ethers");
const {createTestnetGridCycle}=require("../aster-futures-cycle");

test("resume confirmed partial entry, send reduce-only exit once, recover lost acknowledgement",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"aster-cycle-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const agent=Wallet.createRandom();
  const credentials={agentAddress:agent.address,userAddress:agent.address,agentPrivateKey:agent.privateKey};
  const calls=[];
  const request=async (target,{method})=>{
    const url=new URL(target), params=url.searchParams;
    assert.equal(url.origin,"https://fapi.asterdex-testnet.com");
    const id=params.get("newClientOrderId")??params.get("origClientOrderId");
    calls.push(method+" "+id);
    if (method==="POST" && params.get("side")==="SELL") {
      assert.equal(params.get("reduceOnly"),"true");
      assert.equal(params.get("quantity"),"0.10");
      throw Error("Réponse perdue");
    }
    const data={clientOrderId:id,
      status:method==="POST"?"NEW":id.endsWith("-buy")?"CANCELED":"FILLED",executedQty:"0.10"};
    return {ok:true,json:async()=>data};
  };
  const draft={cycleId:"test-1",symbol:"HYPEUSDT",quantity:"0.20",buyPrice:"55",sellPrice:"56"};
  const advance=()=>createTestnetGridCycle(dir,credentials,request)(draft);
  assert.equal((await advance()).state,"ENTRY_PENDING");
  await assert.rejects(advance(),/Réponse perdue/);
  assert.equal((await advance()).state,"COMPLETE");
  assert.deepEqual(calls,["POST grid-test-1-buy","GET grid-test-1-buy","POST grid-test-1-sell","GET grid-test-1-buy","GET grid-test-1-sell"]);
});
