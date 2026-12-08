"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const test=require("node:test");
const {Wallet}=require("ethers");
const {createDedicatedPilot}=require("../aster-futures-dedicated");

test("mainnet pilot uses a single post-only submission then reconciles by ID",async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"aster-pilot-"));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const agent=Wallet.createRandom();
  const credentials={userAddress:agent.address,agentAddress:agent.address,agentPrivateKey:agent.privateKey};
  const calls=[];
  let checks=0;
  const verifyOrder=async order=>{assert.equal(order.symbol,"HYPEUSDT");checks++;};
  const advance=()=>createDedicatedPilot({credentials,dedicatedAddress:agent.address,directory,verifyOrder},async (target,{method})=>{
    const url=new URL(target);
    calls.push(method);
    assert.equal(url.origin,"https://fapi.asterdex.com");
    if (method==="POST") {
      assert.equal(url.searchParams.get("timeInForce"),"GTX");
      assert.equal(url.searchParams.get("newClientOrderId"),"grid-hype-pilot-v1");
      assert.equal(checks,1);
      throw new Error("Acknowledgement lost");
    }
    assert.equal(url.searchParams.get("origClientOrderId"),"grid-hype-pilot-v1");
    return {ok:true,json:async()=>({status:"NEW"})};
  });
  assert.throws(()=>advance()({price:"60",quantity:"0.5"}),/Nominal/);
  const order={price:"55",quantity:"0.1"};
  await assert.rejects(advance()(order),/Acknowledgement lost/);
  assert.deepEqual(await advance()(order),{status:"NEW"});
  assert.deepEqual(calls,["POST","GET"]);
});
