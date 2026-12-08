"use strict";

const {createFuturesOrderClient}=require("./aster-futures-order-client");

function createTestnetOrderClient(credentials,request) {
  return createFuturesOrderClient(credentials,{base:"https://fapi.asterdex-testnet.com",chainId:714},request);
}

module.exports={createTestnetOrderClient};
