"use strict";

const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const test=require("node:test");
const {createOrderJournal}=require("../aster-order-journal");

test("an uncertain submission survives process restart and blocks conflicting reuse",async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"aster-journal-"));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const order={symbol:"HYPEUSDT",clientOrderId:"grid-test-1",quantity:"0.1",price:"55"};
  let submissions=0;
  let lookups=0;
  const client={
    async placeEntry() {
      submissions++;
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory,"HYPEUSDT-grid-test-1.json"),"utf8")),order);
      throw new Error("Connexion perdue");
    },
    async readOrder(symbol,id) {
      lookups++;
      assert.equal(symbol,order.symbol);
      assert.equal(id,order.clientOrderId);
      return {status:"FILLED"};
    },
  };
  await assert.rejects(createOrderJournal(directory,client).submitEntry(order),/Connexion perdue/);
  const restarted=createOrderJournal(directory,client);
  assert.deepEqual(await restarted.submitEntry(order),{status:"FILLED"});
  await assert.rejects(restarted.submitEntry({...order,price:"56"}),/d’autres paramètres/);
  assert.equal(submissions,1);
  assert.equal(lookups,1);
});
