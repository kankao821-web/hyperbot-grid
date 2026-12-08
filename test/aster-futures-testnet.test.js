"use strict";

const assert=require("node:assert/strict");
const test=require("node:test");
const {Wallet,verifyTypedData}=require("ethers");
const {DOMAIN,TYPES}=require("../aster-auth");
const {createTestnetOrderClient}=require("../aster-futures-testnet");

test("an uncertain testnet submission is followed by lookup with the same client order ID",async()=>{
  const wallet=Wallet.createRandom();
  const credentials={agentAddress:wallet.address,agentPrivateKey:wallet.privateKey,userAddress:wallet.address};
  const calls=[];
  const client=createTestnetOrderClient(credentials,async (target,{method})=>{
    const url=new URL(target);
    assert.equal(url.origin,"https://fapi.asterdex-testnet.com");
    assert.equal(url.pathname,"/fapi/v3/order");
    const {searchParams}=url;
    const signature=searchParams.get("signature");
    searchParams.delete("signature");
    assert.equal(verifyTypedData({...DOMAIN,chainId:714},TYPES,{msg:searchParams.toString()},signature),wallet.address);
    calls.push(method);
    if (method==="POST") {
      assert.equal(searchParams.get("newClientOrderId"),"grid-attempt-1");
      assert.equal(searchParams.get("quantity"),"0.10");
      throw new Error("Connexion interrompue");
    }
    assert.equal(searchParams.get("origClientOrderId"),"grid-attempt-1");
    return {ok:true,json:async()=>({clientOrderId:"grid-attempt-1",status:"FILLED"})};
  });
  await assert.rejects(client.placeEntry({symbol:"HYPEUSDT",clientOrderId:"grid-attempt-1",quantity:"0.10",price:"55"}));
  assert.equal((await client.readOrder("HYPEUSDT","grid-attempt-1")).status,"FILLED");
  assert.deepEqual(calls,["POST","GET"]);
});
