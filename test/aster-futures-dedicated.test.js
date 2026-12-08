"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const {Wallet,verifyTypedData}=require("ethers");
const {DOMAIN,TYPES}=require("../aster-auth");
const {createDedicatedFuturesClient}=require("../aster-futures-dedicated");
test("reject another account and sign only an HYPE order lookup for the dedicated account",async()=>{
  const wallet=Wallet.createRandom();
  const credentials={userAddress:wallet.address,agentAddress:wallet.address,agentPrivateKey:wallet.privateKey};
  assert.throws(()=>createDedicatedFuturesClient(credentials,"0x"+"1".repeat(40)),/compte dédié/);
  const client=createDedicatedFuturesClient(credentials,wallet.address,async (target,{method})=>{
    const url=new URL(target), params=url.searchParams;
    assert.equal(url.origin,"https://fapi.asterdex.com");
    assert.equal(method,"GET");
    assert.equal(params.get("symbol"),"HYPEUSDT");
    assert.equal(params.get("origClientOrderId"),"grid-suite-1");
    const signature=params.get("signature");
    params.delete("signature");
    assert.equal(verifyTypedData(DOMAIN,TYPES,{msg:params.toString()},signature),wallet.address);
    return {ok:true,json:async()=>({status:"FILLED"})};
  });
  assert.equal((await client.readOrder("grid-suite-1")).status,"FILLED");
});
