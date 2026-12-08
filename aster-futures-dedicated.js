"use strict";

const {createFuturesOrderClient}=require("./aster-futures-order-client");

function createDedicatedFuturesClient(credentials, dedicatedAddress, request) {
  if (!/^0x[0-9a-f]{40}$/i.test(dedicatedAddress) ||
      credentials.userAddress.toLowerCase()!==dedicatedAddress.toLowerCase()) {
    throw new Error("L’API Wallet enregistrée ne correspond pas au compte dédié.");
  }
  const client=createFuturesOrderClient(credentials,{base:"https://fapi.asterdex.com",chainId:1666},request);
  return {
    readOrder(clientOrderId) {
      return client.readOrder("HYPEUSDT",clientOrderId);
    },
  };
}

module.exports={createDedicatedFuturesClient};
