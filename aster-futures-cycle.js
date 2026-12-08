"use strict";

const path=require("node:path");
const {createTestnetOrderClient}=require("./aster-futures-testnet");
const {createOrderJournal}=require("./aster-order-journal");
const terminal=new Set(["FILLED","CANCELED","EXPIRED","EXPIRED_IN_MATCH","REJECTED"]);

function createTestnetGridCycle(directory,credentials,request) {
  const client=createTestnetOrderClient(credentials,request);
  const journal=createOrderJournal(path.join(directory,credentials.userAddress.toLowerCase()),client);
  return async function advance({cycleId,symbol,quantity,buyPrice,sellPrice}) {
    if (!/^[a-zA-Z0-9_-]{1,25}$/.test(cycleId) || !(Number(sellPrice)>Number(buyPrice))) {
      throw new Error("Identifiant ou prix de sortie du cycle invalide.");
    }
    const buyId="grid-"+cycleId+"-buy";
    const buy=await journal.submitEntry({symbol,clientOrderId:buyId,quantity,price:buyPrice});
    if (buy.clientOrderId!==buyId) throw new Error("Identifiant d’achat inattendu.");
    if (!terminal.has(buy.status)) return {state:"ENTRY_PENDING",buy};
    const filled=Number(buy.executedQty);
    if (!Number.isFinite(filled) || filled<0 || filled>Number(quantity)) throw new Error("Quantité achetée incohérente.");
    if (filled===0) return {state:"ENTRY_CLOSED",buy};
    const sellId="grid-"+cycleId+"-sell";
    const sell=await journal.submitExit({symbol,clientOrderId:sellId,quantity:buy.executedQty,price:sellPrice});
    if (sell.clientOrderId!==sellId) throw new Error("Identifiant de vente inattendu.");
    if (!terminal.has(sell.status)) return {state:"EXIT_PENDING",buy,sell};
    return {state:sell.status==="FILLED" && Number(sell.executedQty)===filled?"COMPLETE":"EXIT_INCOMPLETE",buy,sell};
  };
}

module.exports={createTestnetGridCycle};
