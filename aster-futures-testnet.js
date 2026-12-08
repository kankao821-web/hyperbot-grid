"use strict";

const {DOMAIN,TYPES,nextNonce,verifyAgent}=require("./aster-auth");
const testnetDomain={...DOMAIN,chainId:714};
const ordersUrl="https://fapi.asterdex-testnet.com/fapi/v3/order";

function createTestnetOrderClient(credentials, request=fetch) {
  const wallet=verifyAgent(credentials);

  async function send(method, parameters) {
    const query=new URLSearchParams({
      user:credentials.userAddress,
      signer:credentials.agentAddress,
      nonce:nextNonce(),
      ...parameters,
    }).toString();
    const signature=await wallet.signTypedData(testnetDomain,TYPES,{msg:query});
    const response=await request(ordersUrl+"?"+query+"&signature="+encodeURIComponent(signature),{
      method,signal:AbortSignal.timeout(9000),headers:{accept:"application/json"},
    });
    const data=await response.json();
    if (!response.ok || data?.code<0) {
      const error=new Error("Aster Testnet a refusé la requête ou son résultat est incertain.");
      error.code=data?.code;
      error.httpStatus=response.status;
      throw error;
    }
    if (!data || typeof data!=="object" || Array.isArray(data)) {
      throw new Error("Réponse d’ordre Aster Testnet invalide.");
    }
    return data;
  }

  function identify(symbol,clientOrderId) {
    if (!/^[A-Z0-9]{2,20}USDT$/.test(symbol) || !/^grid-[A-Za-z0-9_-]{1,31}$/.test(clientOrderId)) {
      throw new Error("Paire ou identifiant d’ordre GRID invalide.");
    }
  }

  function placeLimit({symbol,clientOrderId,quantity,price},side) {
      identify(symbol,clientOrderId);
      for (const value of [quantity,price]) {
        if (typeof value!=="string" || !/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)) || Number(value)<=0) {
          throw new Error("Quantité ou prix limite invalide.");
        }
      }
      return send("POST",{
        symbol,side,type:"LIMIT",timeInForce:"GTC",quantity,price,
        newClientOrderId:clientOrderId,
        ...(side==="SELL"?{reduceOnly:"true"}:{}),
      });
  }

  return {
    placeEntry:order=>placeLimit(order,"BUY"),
    placeExit:order=>placeLimit(order,"SELL"),
    readOrder(symbol,clientOrderId) {
      identify(symbol,clientOrderId);
      return send("GET",{symbol,origClientOrderId:clientOrderId});
    },
  };
}

module.exports={createTestnetOrderClient};
