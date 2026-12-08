"use strict";

const path=require("node:path");
const {createOrderJournal}=require("./aster-order-journal");
const {createFuturesOrderClient}=require("./aster-futures-order-client");

function createDedicatedFuturesClient(credentials, dedicatedAddress, request) {
  if (!/^0x[0-9a-f]{40}$/i.test(dedicatedAddress) ||
      credentials.userAddress.toLowerCase()!==dedicatedAddress.toLowerCase()) {
    throw new Error("L’API Wallet enregistrée ne correspond pas au compte dédié.");
  }
  const client=createFuturesOrderClient(credentials,{base:"https://fapi.asterdex.com",chainId:1666,timeInForce:"GTX"},request);
  return {
    readOrder(clientOrderId) {
      return client.readOrder("HYPEUSDT",clientOrderId);
    },
  };
}

function createDedicatedPilot({credentials,dedicatedAddress,directory,verifyOrder},request) {
  const reader=createDedicatedFuturesClient(credentials,dedicatedAddress,request);
  const client=createFuturesOrderClient(credentials,{base:"https://fapi.asterdex.com",chainId:1666,timeInForce:"GTX"},request);
  const clientOrderId="grid-hype-pilot-v1";
  const journal=createOrderJournal(path.join(directory,dedicatedAddress.toLowerCase()),{
    async placeEntry(order) {
      await verifyOrder(order);
      return client.placeEntry(order);
    },
    readOrder(_symbol,id) {
      return reader.readOrder(id);
    },
  });
  return ({price,quantity})=>{
    if (![price,quantity].every(value=>typeof value==="string" && /^\d+(?:\.\d+)?$/.test(value)) ||
        !(Number(price)*Number(quantity)>0 && Number(price)*Number(quantity)<20)) {
      throw new Error("Nominal pilote invalide.");
    }
    return journal.submitEntry({symbol:"HYPEUSDT",clientOrderId,quantity,price});
  };
}

module.exports={createDedicatedFuturesClient,createDedicatedPilot};
