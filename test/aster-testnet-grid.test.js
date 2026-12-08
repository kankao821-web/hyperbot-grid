"use strict";

const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const {test}=require("node:test");
const {advanceTestnetGrid}=require("../aster-testnet-grid");

test("rearms completed levels and resumes an unfinished cycle with the same identifier",async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"aster-grid-test-"));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const config={
    directory,scope:"0x"+"1".repeat(40),budget:10,rearm:true,
    levels:[{cycleId:"level-1",symbol:"HYPEUSDT",quantity:"0.1",buyPrice:"55",sellPrice:"56"}],
  };
  const complete=async()=>({state:"COMPLETE"});
  const pending=async()=>({state:"EXIT_PENDING"});
  const [first]=await advanceTestnetGrid(config,complete);
  const [second]=await advanceTestnetGrid(config,pending);
  const [retried]=await advanceTestnetGrid(config,pending);
  assert.equal(first.cycleId,"level-1");
  assert.notEqual(second.cycleId,first.cycleId);
  assert.deepEqual(retried,second);
  await advanceTestnetGrid(config,complete);
  const [third]=await advanceTestnetGrid(config,pending);
  assert.notEqual(third.cycleId,second.cycleId);
});
