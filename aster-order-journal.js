"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");

function createOrderJournal(directory,client) {
  async function submit({symbol,clientOrderId,quantity,price},side) {
    if (!/^[A-Z0-9]{2,20}USDT$/.test(symbol) || !/^grid-[A-Za-z0-9_-]{1,31}$/.test(clientOrderId)) {
      throw new Error("Paire ou identifiant d’ordre GRID invalide.");
    }
    const intent={symbol,clientOrderId,quantity,price};
    if (side==="SELL") intent.side=side;
    const filename=path.join(directory,symbol+"-"+clientOrderId+".json");
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    let handle;
    try {
      handle=await fs.open(filename,"wx",0o600);
    } catch (error) {
      if (error.code!=="EEXIST") throw error;
      const saved=JSON.parse(await fs.readFile(filename,"utf8"));
      if (saved.side!==intent.side || Object.keys(intent).some(key=>saved[key]!==intent[key])) {
        throw new Error("Cet identifiant GRID correspond déjà à d’autres paramètres.");
      }
      return client.readOrder(symbol,clientOrderId);
    }
    try {
      await handle.writeFile(JSON.stringify(intent));
      await handle.sync();
    } finally {
      await handle.close();
    }
    const journalDirectory=await fs.open(directory,"r");
    try {
      await journalDirectory.sync();
    } finally {
      await journalDirectory.close();
    }
    // A recorded intent with an unknown outcome is looked up, never submitted again.
    return side==="SELL" ? client.placeExit(intent) : client.placeEntry(intent);
  }

  return {submitEntry:order=>submit(order,"BUY"),submitExit:order=>submit(order,"SELL")};
}

module.exports={createOrderJournal};
