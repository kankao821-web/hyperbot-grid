"use strict";

const {createHash}=require("node:crypto");
const fs=require("node:fs/promises");
const path=require("node:path");

async function advanceTestnetGrid({directory,scope,levels,budget,rearm=false},advance) {
  if (typeof rearm!=="boolean" || !/^0x[0-9a-f]{40}$/i.test(scope) || !Array.isArray(levels) || !levels.length ||
      levels.length>500 || !(Number.isFinite(budget) && budget>0 && budget<=20)) {
    throw Error("Configuration de grille de test invalide.");
  }
  const ids=new Set();
  let total=0;
  for (const {cycleId,symbol,quantity,buyPrice,sellPrice} of levels) {
    if (!/^[a-zA-Z0-9_-]{1,25}$/.test(cycleId) || ids.has(cycleId) || symbol!=="HYPEUSDT" ||
        ![quantity,buyPrice,sellPrice].every(value=>typeof value==="string" &&
          /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) && Number(value)>0) ||
        !(Number(sellPrice)>Number(buyPrice))) throw Error("Niveau de grille de test invalide.");
    ids.add(cycleId);
    total+=Number(buyPrice)*Number(quantity);
  }
  if (total>budget+1e-9) throw Error("Le nominal de la grille de test dépasse le budget.");
  const folder=path.join(directory,scope.toLowerCase());
  await fs.mkdir(folder,{recursive:true,mode:0o700});
  const manifest=path.join(folder,"grid-testnet.json");
  const content=JSON.stringify({budget,levels});
  try {
    await fs.writeFile(manifest,content,{flag:"wx",mode:0o600,flush:true});
  } catch (error) {
    if (error.code!=="EEXIST") throw error;
    if (await fs.readFile(manifest,"utf8")!==content) throw Error("Les réglages diffèrent de la grille de test enregistrée.");
  }
  const completedDirectory=path.join(folder,"completed-cycles");
  const completed=new Set();
  if (rearm) {
    await fs.mkdir(completedDirectory,{recursive:true,mode:0o700});
    for (const id of await fs.readdir(completedDirectory)) completed.add(id);
  }

  const results=[];
  for (const level of levels) {
    let cycleId=level.cycleId;
    for (let generation=1; rearm && completed.has(cycleId); generation++) {
      const digest=createHash("sha256").update(level.cycleId+":"+generation).digest("hex");
      cycleId="r-"+digest.slice(0,23);
      if (ids.has(cycleId)) throw Error("Identifiant de réarmement déjà utilisé par un niveau.");
    }
    const {state,buy,sell}=await advance({...level,cycleId});
    if (rearm && state==="COMPLETE") {
      await fs.mkdir(path.join(completedDirectory,cycleId),{recursive:true,mode:0o700});
    }
    results.push({cycleId,state,buy:buy?.status,sell:sell?.status});
    if (state==="EXIT_INCOMPLETE") break;
  }
  return results;
}

module.exports={advanceTestnetGrid};
