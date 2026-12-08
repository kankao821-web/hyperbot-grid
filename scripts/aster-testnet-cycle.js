"use strict";

const fs=require("node:fs/promises");
const {advanceTestnetGrid}=require("../aster-testnet-grid");
const path=require("node:path");
const {createTestnetGridCycle}=require("../aster-futures-cycle");

async function main() {
  const sessionFile=process.argv[2];
  const journalDirectory=process.argv[3];
  if (!sessionFile || !journalDirectory) {
    throw Error("Utilisation : node scripts/aster-testnet-cycle.js réglages.json dossier-journal");
  }
  const credentials={
    userAddress:process.env.ASTER_TESTNET_ACCOUNT,
    agentAddress:process.env.ASTER_TESTNET_AGENT,
    agentPrivateKey:process.env.ASTER_TESTNET_AGENT_KEY,
  };
  if (![credentials.userAddress,credentials.agentAddress].every(address=>/^0x[0-9a-f]{40}$/i.test(address)) ||
      !/^(?:0x)?[0-9a-f]{64}$/i.test(credentials.agentPrivateKey)) {
    throw Error("Les trois variables ASTER_TESTNET du compte de test sont requises.");
  }
  const draft=JSON.parse(await fs.readFile(sessionFile,"utf8"));
  const advance=createTestnetGridCycle(path.resolve(journalDirectory),credentials);
  if (Array.isArray(draft.levels)) {
    const results=await advanceTestnetGrid({directory:path.resolve(journalDirectory),
      scope:credentials.userAddress,levels:draft.levels,budget:draft.budget,rearm:draft.rearm},advance);
    console.log(JSON.stringify(results));
    return;
  }
  const {state,buy,sell}=await advance(draft);
  console.log(JSON.stringify({state,buy:buy?.status,sell:sell?.status}));
}
main().catch(error=>{
  const code=Number.isInteger(error.code)?" (code Aster "+error.code+")":"";
  const safeMessage=error instanceof SyntaxError ? "Les réglages JSON sont invalides." :
    /^Utilisation|^Les trois|^Identifiant|^Quantité|^Paire|^Le nominal|^Les réglages diffèrent|^Niveau de grille|^Configuration de grille/.test(error.message) ? error.message :
      "Le cycle de test n’a pas avancé. Consulte l’ordre avec le même identifiant avant toute nouvelle tentative.";
  console.error(safeMessage+code);
  process.exitCode=1;
});
