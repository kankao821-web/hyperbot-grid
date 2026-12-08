"use strict";
const http=require("node:http"),fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {verifyAgent,signedGet}=require("./aster-auth");
const paper=require("./paper-grid");
const {createDedicatedPilot,createDedicatedFuturesClient}=require("./aster-futures-dedicated");
const risk=require("./trade-risk");
const PORT=Number(process.env.PORT||3000),PASS=process.env.DASHBOARD_PASSWORD||"";
if(!PASS){console.error("DASHBOARD_PASSWORD absent : démarrage refusé");process.exit(1);}
const storage=process.env.DATA_DIR||path.join(__dirname,".hyperbot-data");
fs.mkdirSync(storage,{recursive:true});const filename=path.join(storage,"paper-grid.json");
const defaultConfig=()=>({capital:100,levels:4,rangePct:6,allocationPct:60,minOrder:10,maxOrder:25,feeBps:10});
function initial(){return {mode:"paper",running:false,market:"spot",symbol:"BTCUSDT",config:defaultConfig(),usdt:100,btc:0,reference:0,lastPrice:0,updatedAt:null,lastFillAt:null,marketError:null,trades:[],startedAt:null};}
let state=initial();try{if(fs.existsSync(filename)){const s=JSON.parse(fs.readFileSync(filename,"utf8"));state={...initial(),...s,running:!!s.running}}}catch(e){console.error("État non rechargé",e.message);}
function save(){try{const t=filename+".tmp";fs.writeFileSync(t,JSON.stringify(state));fs.renameSync(t,filename)}catch(e){console.error("Persistance échouée",e.message)}}

// API Wallet: stored only on Railway persistent volume, encrypted at rest using AES-256-GCM.
// Never return the private key to the browser. Never place it in logs.
const credentialFile=path.join(storage,"aster-agent.enc");
const credentialKeyRaw=process.env.ASTER_CREDENTIALS_ENCRYPTION_KEY||"";
const credentialKey=credentialKeyRaw?crypto.createHash("sha256").update(credentialKeyRaw,"utf8").digest():null;
const addressOK=x=>typeof x==="string"&&/^0x[a-fA-F0-9]{40}$/.test(x);
const agentKeyOK=x=>typeof x==="string"&&/^(0x)?[a-fA-F0-9]{64}$/.test(x);
function readCredentials(){if(!credentialKey||!fs.existsSync(credentialFile))return null;const payload=JSON.parse(fs.readFileSync(credentialFile,"utf8"));const decipher=crypto.createDecipheriv("aes-256-gcm",credentialKey,Buffer.from(payload.iv,"base64"));decipher.setAuthTag(Buffer.from(payload.tag,"base64"));const plain=Buffer.concat([decipher.update(Buffer.from(payload.data,"base64")),decipher.final()]);return JSON.parse(plain.toString("utf8"))}
function writeCredentials(value){if(!credentialKey)throw Error("Chiffrement non configuré sur Railway");const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv("aes-256-gcm",credentialKey,iv);const encrypted=Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()]);const payload={v:1,iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64"),data:encrypted.toString("base64")};const tmp=credentialFile+".tmp";fs.writeFileSync(tmp,JSON.stringify(payload),{mode:0o600});fs.renameSync(tmp,credentialFile);fs.chmodSync(credentialFile,0o600)}
function credentialStatus(){try{const d=readCredentials();return {configured:!!d,userAddress:d?.userAddress||null,agentAddress:d?.agentAddress||null,privateKeyStored:!!d?.agentPrivateKey,storage:"Railway volume · AES-256-GCM",spotTradingReady:false,futuresTradingReady:false,accountVerified:false,liveTradingEnabled:false,reason:d?"Identifiants enregistrés de façon chiffrée. Authentification Aster et ordres réels non encore activés.":"Aucune API Wallet enregistrée."}}catch{return {configured:false,error:"Déchiffrement impossible. Vérifier la clé de chiffrement Railway.",liveTradingEnabled:false}}}

let prices={spot:null,futures:null},lastQuoteAt={spot:null,futures:null};let polling=false;
let gridRevision=0;
const TOP_BASES="BTC ETH BNB SOL XRP DOGE TRX ADA HYPE AVAX LINK XLM SUI BCH LTC HBAR TON SHIB DOT UNI NEAR APT PEPE ICP ETC XMR AAVE CRO TAO FIL ATOM ARB OP INJ WLD RENDER FET ALGO VET SEI STX TIA JUP BONK ENA GRT LDO SAND MANA AXS THETA RUNE CRV COMP MKR SNX DYDX PENDLE ZEC DASH EOS XTZ KAVA KSM FLOW CHZ GALA IMX GNO RSR 1INCH ZIL MINA NEO IOTA QTUM ENS CAKE JTO WIF FLOKI PYTH ONDO PAXG XAUT ETHFI STRK ZK ZRO BLUR NOT BRETT TURBO POPCAT MEW ORDI SATS BOME RAY KAS FARTCOIN VIRTUAL JASMY".split(" ");
const catalog={spot:[],futures:[],at:null,errors:{}};
const marketVolumes={spot:new Map(),futures:new Map()};
async function refreshMarketVolumes(market) {
  try {
    const {json}=await upstream(market,"ticker/24hr");
    if (!Array.isArray(json)) return;
    marketVolumes[market]=new Map(json
      .filter(row=>row.quoteVolume!=null && Number.isFinite(Number(row.quoteVolume)) && Number(row.quoteVolume)>=0)
      .map(row=>[row.symbol,Number(row.quoteVolume)]));
  } catch {}
}
async function refreshCatalog(){for(const market of ["spot","futures"]){try{const {json}=await upstream(market,"exchangeInfo");if(!Array.isArray(json.symbols))throw Error("Liste de symboles invalide");const symbols=json.symbols.filter(x=>x&&x.symbol&&x.quoteAsset==="USDT"&&x.status==="TRADING"&&!x.symbol.startsWith("TEST")).map(x=>({symbol:x.symbol,base:x.baseAsset||x.symbol.replace(/USDT$/,""),quote:"USDT",filters:x.filters||[]}));catalog[market]=symbols;delete catalog.errors[market]}catch(err){catalog.errors[market]=String(err.message||err)}}catalog.at=new Date().toISOString();void Promise.all(["spot","futures"].map(refreshMarketVolumes))}
function available(market,symbol){return catalog[market].some(x=>x.symbol===symbol)}
function validSymbol(market,symbol){return typeof symbol==="string"&&/^[A-Z0-9]{2,25}USDT$/.test(symbol)&&available(market,symbol)}

async function upstream(market,resource,query=""){const base=market==="futures"?"https://fapi.asterdex.com":"https://sapi.asterdex.com";const group=market==="futures"?"fapi":"api";let error;for(const version of ["v3","v1"]){const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),8000);try{const url=base+"/"+group+"/"+version+"/"+resource+query;const resp=await fetch(url,{signal:ctl.signal,headers:{"accept":"application/json","user-agent":"HyperBot-AsterCloud/1.0"}});if(!resp.ok)throw new Error("Aster HTTP "+resp.status+" "+version);const json=await resp.json();if(json&&typeof json==="object"&&Number(json.code)<0)throw new Error(json.msg||"Aster erreur "+json.code);return {json,version}}catch(e){error=e}finally{clearTimeout(timer)}}throw error||new Error("API Aster inaccessible");}
const isValidConfig=paper.valid;
function account(){const p=state.lastPrice||0;const nav=state.usdt+state.btc*p;return {running:state.running,mode:"paper",market:state.market,symbol:state.symbol,config:state.config,usdt:state.usdt,btc:state.btc,price:p,nav,pnl:nav-state.config.capital,reference:state.reference,gridTriggers:paper.triggers(state),stepPct:state.config.rangePct/state.config.levels,updatedAt:state.updatedAt,lastQuoteAt:lastQuoteAt.spot,marketError:state.marketError,trades:state.trades.slice(-100).reverse(),startedAt:state.startedAt,realAccountConnected:false,realTradingEnabled:false};}
async function tick(){if(polling)return;polling=true;const revision=gridRevision,symbol=state.symbol;try{const {json}=await upstream("spot","ticker/price","?symbol="+encodeURIComponent(symbol));if(revision!==gridRevision)return;const price=Number(json.price);if(!Number.isFinite(price)||price<=0)throw new Error("Cours "+state.symbol+" invalide");prices.spot=price;lastQuoteAt.spot=new Date().toISOString();state.lastPrice=price;state.updatedAt=lastQuoteAt.spot;state.marketError=null;if(state.running)paper.step(state,price);save()}catch(e){if(revision!==gridRevision)return;state.marketError=String(e.message||e).slice(0,200);console.error("Aster Spot:",state.marketError)}finally{polling=false}}
function authorized(req){const value=req.headers.authorization||"";if(!value.startsWith("Basic "))return false;let pair;try{pair=Buffer.from(value.slice(6),"base64").toString("utf8")}catch{return false}const idx=pair.indexOf(":");if(idx<0||pair.slice(0,idx)!=="admin")return false;const given=Buffer.from(pair.slice(idx+1)),wanted=Buffer.from(PASS);return given.length===wanted.length&&crypto.timingSafeEqual(given,wanted)}
function json(res,status,obj){res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","access-control-allow-origin":"none"});res.end(JSON.stringify(obj))}
function body(req){return new Promise((resolve,reject)=>{let data="";req.on("data",x=>{data+=x;if(data.length>20000)reject(new Error("Requête trop grande"))});req.on("end",()=>{try{resolve(JSON.parse(data||"{}"))}catch{reject(new Error("JSON invalide"))}});req.on("error",reject)})}
const ui=fs.readFileSync(path.join(__dirname,"dashboard.html"));const dashboardJS=fs.readFileSync(path.join(__dirname,"dashboard.js"));const paperJS=fs.readFileSync(path.join(__dirname,"paper-grid.js"));const connectionJS=fs.readFileSync(path.join(__dirname,"connection.js"));
function groupHourlyCandles(rows,hours) {
  const duration=hours*3600000;
  const grouped=[];
  for(const row of rows) {
    const start=Math.floor(row[0]/duration)*duration;
    const previous=grouped.at(-1);
    if(previous?.[0]===start) {
      previous[2]=Math.max(previous[2],Number(row[2]));
      previous[3]=Math.min(previous[3],Number(row[3]));
      previous[4]=row[4];
      previous[5]+=Number(row[5]);
    } else if(row[0]===start) {
      grouped.push([start,row[1],Number(row[2]),Number(row[3]),row[4],Number(row[5])]);
    }
  }
  return grouped;
}

function planFuturesEntries({lower,upper,levels,budget,mark},filters) {
  const priceFilter=filters.find(item=>item.filterType==="PRICE_FILTER");
  const lot=filters.find(item=>item.filterType==="LOT_SIZE");
  const minimum=filters.find(item=>item.filterType==="MIN_NOTIONAL");
  const tick=Number(priceFilter?.tickSize), step=Number(lot?.stepSize);
  const minQty=Number(lot?.minQty), maxQty=Number(lot?.maxQty);
  const minNotional=Number(minimum?.notional ?? minimum?.minNotional ?? 0);
  if (!(tick>0 && step>0 && minQty>0 && maxQty>=minQty && minNotional>=0 && mark>0)) return null;
  const spacing=(upper-lower)/levels;
  const entries=[];
  const seen=new Set();
  let total=0;
  for (let level=levels-1;level>=0;level--) {
    const price=Number((Math.floor((lower+level*spacing)/tick+1e-10)*tick).toPrecision(14));
    if (price<lower || price>=mark || price<=0 || seen.has(price)) continue;
    if (price<Number(priceFilter.minPrice) ||
        (Number(priceFilter.maxPrice)>0 && price>Number(priceFilter.maxPrice))) continue;
    seen.add(price);
    const increments=Math.max(0,Math.ceil((minNotional/price-minQty)/step-1e-10));
    const quantity=Number((minQty+increments*step).toPrecision(14));
    const notional=price*quantity;
    if (quantity>maxQty || total+notional>budget+1e-9) continue;
    total+=notional;
    entries.push({price,quantity,notional});
  }
  return {entries,total};
}

function btcMarginBlockers(mode,exchangeInfo) {
  const blockers=[];
  if (mode?.multiAssetsMargin!==true) {
    blockers.push(mode?.multiAssetsMargin===false?"Le compte Futures est en mode mono-actif.":"Le mode de marge Futures n’a pas pu être confirmé.");
  }
  const btc=Array.isArray(exchangeInfo?.assets) ? exchangeInfo.assets.find(item=>item.asset==="BTC") : undefined;
  if (btc?.marginAvailable!==true) {
    blockers.push(btc?.marginAvailable===false?"Aster indique que le BTC est inéligible comme garantie en mode multi-actifs.":"Aster ne confirme pas l’admissibilité du BTC en garantie.");
  }
  return blockers;
}

async function futuresAssetPrices(balances,btcPrice) {
  const values={USDT:1,BTC:btcPrice};
  const assets=[...new Set(balances.filter(row=>Number(row.balance)>0 &&
    /^[A-Z0-9]{2,18}$/.test(row.asset) && !Object.hasOwn(values,row.asset)).map(row=>row.asset))];
  const quotes=await Promise.allSettled(assets.map(asset=>upstream("spot","ticker/price","?symbol="+encodeURIComponent(asset+"USDT"))));
  quotes.forEach((result,index)=>{
    const price=Number(result.value?.json?.price);
    if (result.status==="fulfilled" && price>0 && Number.isFinite(price)) values[assets[index]]=price;
  });
  return values;
}

function futuresWalletBlockers({balances,positions,orders,positionMode,assetPrices,symbol,leverage}) {
  const blockers=[];
  if (positionMode?.dualSidePosition!==false) blockers.push("Le mode Futures à sens unique n’est pas confirmé.");
  const target=positions.filter(row=>row.symbol===symbol && row.positionSide==="BOTH");
  if (target.length!==1 || Number(target[0].leverage)!==leverage) blockers.push("Le levier ×"+leverage+" du contrat HYPE/USDT n’est pas confirmé.");
  if (positions.some(row=>!Number.isFinite(Number(row.positionAmt)) || Number(row.positionAmt)!==0)) {
    blockers.push("Le portefeuille Futures contient déjà une position ou un statut de position indéterminé.");
  }
  if (orders.length) blockers.push("Le portefeuille Futures contient déjà des ordres ouverts.");
  let gross=0;
  let unvalued=false;
  for (const row of balances) {
    const balance=Number(row.balance);
    if (!Number.isFinite(balance) || balance<0) {
      unvalued=true;
      continue;
    }
    if (!balance) continue;
    const assetPrice=Object.hasOwn(assetPrices,row.asset)?assetPrices[row.asset]:undefined;
    if (assetPrice>0) gross+=balance*assetPrice;
    else unvalued=true;
  }
  if (unvalued) blockers.push("Le portefeuille comporte un solde non valorisé ou débiteur. Le plafond de 20 USDT ne peut pas être contrôlé.");
  else if (gross>20+1e-9) blockers.push("La valeur du portefeuille Futures dépasse le plafond global de 20 USDT.");
  return blockers;
}

async function futuresPilotStatus(res) {
  const dedicatedAddress=process.env.ASTER_DEDICATED_ACCOUNT;
  const credentials=readCredentials();
  if (!addressOK(dedicatedAddress) || !credentials) return json(res,403,{error:"Compte dédié non vérifié."});
  const client=createDedicatedFuturesClient(credentials,dedicatedAddress);
  const order=await client.readOrder("grid-hype-pilot-v1");
  return json(res,200,{clientOrderId:order.clientOrderId,status:order.status,executedQty:order.executedQty});
}

async function futuresPreflight(req,res,pilot=false) {
  const draft=await body(req);
  if (pilot && process.env.ASTER_ENABLE_SINGLE_PILOT!=="true") {
    return json(res,403,{error:"Le pilote réel est désactivé sur le serveur."});
  }
  if (pilot && draft.confirm!=="HYPEUSDT LONG X"+draft.leverage) {
    return json(res,400,{error:"Confirmation explicite de l’ordre pilote requise."});
  }
  const {symbol}=draft;
  const [leverage,lower,upper,levels,btcCollateral,reserve]=
    ["leverage","lowerPrice","upperPrice","levels","btcCollateral","reserve"].map(key=>Number(draft[key]));
  const total=btcCollateral+reserve;
  if (symbol!=="HYPEUSDT" || ![1,300].includes(leverage) || !(lower>0 && upper>lower) ||
      !Number.isInteger(levels) || levels<2 || levels>500 ||
      !(btcCollateral>0 && reserve>=0 && total<=20+1e-9)) {
    return json(res,400,{error:"Réglages attendus : HYPE/USDT, LONG ×1 ou ×300, bornes valides, de 2 à 500 grilles et 20 USDT maximum réserve comprise."});
  }
  const credentials=readCredentials();
  if (!credentials) return json(res,400,{error:"Aucune API Wallet enregistrée."});
  const [balances,positions,orders,quote,markQuote,marginMode,exchangeInfo,positionMode,bracketResponse]=await Promise.all([
    signedGet("futures","balance",credentials),
    signedGet("futures","positionRisk",credentials),
    signedGet("futures","openOrders",credentials),
    upstream("spot","ticker/price","?symbol=BTCUSDT"),
    upstream("futures","premiumIndex","?symbol=HYPEUSDT"),
    signedGet("futures","multiAssetsMargin",credentials),
    upstream("futures","exchangeInfo"),
    signedGet("futures","positionSide/dual",credentials),
    signedGet("futures","leverageBracket",credentials,{symbol}),
  ]);
  if (![balances,positions,orders].every(Array.isArray)) throw Error("Réponse du compte Aster incomplète.");
  const price=Number(quote.json?.price);
  if (!(price>0 && Number.isFinite(price))) throw Error("Cours BTC indisponible.");
  const [btc,usdt]=["BTC","USDT"].map(asset=>Number(balances.find(row=>row.asset===asset)?.availableBalance ?? 0));
  const blockers=[
    ...btcMarginBlockers(marginMode,exchangeInfo.json),
    ...futuresWalletBlockers({balances,positions,orders,positionMode,assetPrices:await futuresAssetPrices(balances,price),symbol,leverage}),
  ];
  if (!(btc*price+1e-9>=btcCollateral)) blockers.push("BTC disponible dans le portefeuille Futures insuffisant à la valeur de marché.");
  if (!(usdt>=reserve)) blockers.push("USDT disponibles dans le portefeuille Futures insuffisants pour la réserve.");
  if (!catalog.futures.some(pair=>pair.symbol===symbol)) await refreshCatalog();
  const filters=catalog.futures.find(pair=>pair.symbol===symbol)?.filters ?? [];
  const plan=planFuturesEntries({lower,upper,levels,budget:btcCollateral,mark:Number(markQuote.json?.markPrice)},filters);
  if (!plan) blockers.push("Filtres de quantité ou cours de référence indisponibles.");
  else if (!plan.entries.length) blockers.push("Aucun niveau d’achat sous le cours de référence accessible avec ce budget nominal.");
  const brackets=(Array.isArray(bracketResponse)?bracketResponse.find(row=>row.symbol===symbol):bracketResponse)?.brackets;
  const plannedNotional=plan?.entries[0]?.notional;
  if (plannedNotional>0 && (!Array.isArray(brackets) || !brackets.some(bracket=>
      plannedNotional>=Number(bracket.notionalFloor) && plannedNotional<=Number(bracket.notionalCap) &&
      leverage<=Number(bracket.initialLeverage)))) {
    blockers.push("Aster ne confirme pas ce levier pour le nominal de l’ordre d’essai.");
  }
  if (pilot) {
    const candidate=plan?.entries.find(entry=>entry.price===Number(draft.orderPrice) && entry.quantity===Number(draft.orderQuantity));
    if (blockers.length || !candidate || candidate!==plan.entries[0] || !(candidate.notional<btcCollateral)) {
      return json(res,409,{error:"L’ordre confirmé ne passe pas les contrôles avec les données actuelles.",blockers});
    }
    const submit=createDedicatedPilot({
      credentials,dedicatedAddress:process.env.ASTER_DEDICATED_ACCOUNT,directory:path.join(storage,"futures-pilot"),
      verifyOrder:async order=>{
        const {json:book}=await upstream("futures","ticker/bookTicker","?symbol=HYPEUSDT");
        if (!(Number(book?.askPrice)>Number(order.price))) throw Error("Le prix limite doit rester sous la meilleure offre.");
      },
    });
    const order=await submit({price:String(candidate.price),quantity:String(candidate.quantity)});
    return json(res,200,{clientOrderId:order.clientOrderId,status:order.status,executedQty:order.executedQty});
  }
  const dedicated=process.env.ASTER_DEDICATED_ACCOUNT;
  const accountMatches=addressOK(dedicated) && credentials.userAddress.toLowerCase()===dedicated.toLowerCase();
  if (!accountMatches) blockers.push("L’API Wallet ne correspond pas au compte dédié configuré.");
  const pilotEnabled=accountMatches && process.env.ASTER_ENABLE_SINGLE_PILOT==="true" && blockers.length===0;
  return json(res,200,{account:credentials.userAddress,blockers,plan,pilotEnabled,executionEnabled:false});
}

async function gridLabAsterDiagnostic(res) {
  const status = credentialStatus();
  let rows = "<li>Agent Aster indisponible sur ce compte Cloud.</li>";
  if (status.configured) {
    const credentials = readCredentials();
    const checks = [
      ["Solde Futures", "balance", {}],
      ["Positions HYPE/USDT", "positionRisk", {symbol:"HYPEUSDT"}],
      ["Ordres ouverts HYPE/USDT", "openOrders", {symbol:"HYPEUSDT"}],
    ];
    const results = [];
    for (const [label, endpoint, params] of checks) {
      let message = "Lecture indisponible";
      try {
        const data = await signedGet("futures", endpoint, credentials, params);
        if (Array.isArray(data)) message = "Lecture confirmée";
      } catch (error) {
        const code = String(error.message).match(/\(code (-?\d+)\)$/)?.[1];
        if (code) message += " (code " + code + ")";
      }
      results.push("<li><strong>" + label + "</strong> · " + message + "</li>");
    }
    rows = results.join("");
  }
  res.writeHead(200, {
    "content-type":"text/html; charset=utf-8",
    "cache-control":"no-store",
    "referrer-policy":"no-referrer",
    "x-content-type-options":"nosniff",
    "content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(`<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Diagnostic Aster · Grid Lab</title><style>body{max-width:36rem;margin:10vh auto;padding:0 1.25rem;background:#0b0e13;color:#edf2fa;font:16px/1.6 system-ui}li{margin:.8rem 0}a{color:#8bd6ff}</style><main><h1>Connexion Aster de Grid Lab</h1><p>Diagnostic en lecture seule avec l’Agent enregistré sur HyperBot Aster Cloud.</p><ul>${rows}</ul><p><a href="https://hyperbot-grid-lab.kankao821.chatgpt.site/aster-connexion.html">Revenir à Grid Lab</a></p></main></html>`);
}

const server=http.createServer(async(req,res)=>{const url=new URL(req.url,"http://localhost");if(url.pathname==="/health"){return json(res,startupTest.ok?200:503,{ok:startupTest.ok,service:"HyperBot Aster",mode:"paper",running:state.running,lastQuoteAt:lastQuoteAt.spot,marketError:state.marketError,checks:startupTest.checks,version:"selftest-1"})}if(!authorized(req)){res.writeHead(401,{"www-authenticate":'Basic realm="HyperBot Aster Cloud", charset="UTF-8"',"cache-control":"no-store"});return res.end("Authentification requise")}try{if(!["GET","HEAD","OPTIONS"].includes(req.method)){const origin=req.headers.origin;const host=req.headers.host||"";if(origin){let valid=false;try{const parsed=new URL(origin);valid=(parsed.host===host&&["http:","https:"].includes(parsed.protocol))}catch{}if(!valid)return json(res,403,{error:"Origine de requête refusée (protection CSRF)"})}if(req.headers["sec-fetch-site"]==="cross-site")return json(res,403,{error:"Requête intersite refusée"})}if(req.method==="GET"&&url.pathname==="/api/trading/futures-pilot")return await futuresPilotStatus(res);if(req.method==="POST"&&url.pathname==="/api/trading/futures-pilot")return await futuresPreflight(req,res,true);if(req.method==="POST"&&url.pathname==="/api/trading/futures-preflight")return await futuresPreflight(req,res);if(req.method==="POST"&&url.pathname==="/api/trading/risk-preview"){const payload=await body(req);const result=risk.assess({...payload,authorized:false,killSwitch:true});return json(res,200,{...result,liveTradingEnabled:false,reason:"Simulation des contrôles uniquement. Aucun ordre réel ne peut être envoyé."})}if(req.method==="GET"&&url.pathname==="/connection.js"){res.writeHead(200,{"content-type":"application/javascript; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"});return res.end(connectionJS)}if(req.method==="GET"&&url.pathname==="/paper-grid.js"){res.writeHead(200,{"content-type":"application/javascript; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"});return res.end(paperJS)}if(req.method==="GET"&&url.pathname==="/dashboard.js"){res.writeHead(200,{"content-type":"application/javascript; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"});return res.end(dashboardJS)}if(req.method==="GET"&&(url.pathname==="/"||url.pathname==="/dashboard")){res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-frame-options":"DENY","content-security-policy":"default-src 'self' https://unpkg.com; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://cdn.jsdelivr.net; connect-src 'self'"});return res.end(ui)}if(req.method==="GET"&&url.pathname==="/api/symbols"){if(!catalog.at||Date.now()-Date.parse(catalog.at)>(catalog.errors.spot||catalog.errors.futures?60000:1800000))await refreshCatalog();const market=url.searchParams.get("market")==="futures"?"futures":"spot";const listed=catalog[market];const top=listed.filter(x=>TOP_BASES.includes(x.base)).sort((a,b)=>TOP_BASES.indexOf(a.base)-TOP_BASES.indexOf(b.base));return json(res,200,{market,top:top.slice(0,100),all:listed.map(x=>({symbol:x.symbol,base:x.base,...(market==="futures"?{filters:x.filters}:{}),volume24h:marketVolumes[market].get(x.symbol)??null})),count:listed.length,updatedAt:catalog.at,error:catalog.errors[market]||null,warning:"Disponibilité des paires vérifiée sur Aster, classement indicatif et non classement mondial en temps réel"})}if(req.method==="GET"&&url.pathname==="/api/state")return json(res,200,account());if(req.method==="GET"&&url.pathname==="/api/market"){const market=url.searchParams.get("market")==="futures"?"futures":"spot";const symbol=url.searchParams.get("symbol")||"BTCUSDT";if(!validSymbol(market,symbol)&&!(symbol==="BTCUSDT"&&catalog[market].length===0))return json(res,400,{error:"Paire non disponible sur Aster "+market});const [{json:t,version},{json:p}]=await Promise.all([upstream(market,"ticker/24hr","?symbol="+encodeURIComponent(symbol)),upstream(market,"ticker/price","?symbol="+encodeURIComponent(symbol))]);return json(res,200,{market,symbol,version,price:Number(p.price),changePct:Number(t.priceChangePercent),high:Number(t.highPrice),low:Number(t.lowPrice),volume:Number(t.volume),at:new Date().toISOString()})}if(req.method==="GET"&&url.pathname==="/api/candles"){const market=url.searchParams.get("market")==="futures"?"futures":"spot",interval=url.searchParams.get("interval")||"5m";if(!["1m","5m","15m","1h","2h","3h","4h","1d"].includes(interval))return json(res,400,{error:"Intervalle invalide"});const symbol=url.searchParams.get("symbol")||"BTCUSDT";if(!validSymbol(market,symbol)&&!(symbol==="BTCUSDT"&&catalog[market].length===0))return json(res,400,{error:"Paire non disponible sur Aster "+market});const startRaw=url.searchParams.get("startTime"),endRaw=url.searchParams.get("endTime");
const ranged=startRaw!==null||endRaw!==null;
let historyQuery="",historyLimit=300;
if(ranged){
  const start=Number(startRaw),end=Number(endRaw);
  const step={"1h":3600000,"4h":14400000,"1d":86400000}[interval];
  if(!step||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<=0||end<=start||end-start>366*86400000||end>Date.now()||Math.ceil((end-start)/step)>500) return json(res,400,{error:"Période de backtest invalide."});
  historyQuery="&startTime="+start+"&endTime="+(end-1);
  historyLimit=Math.ceil((end-start)/step);
}
const groupedHours=interval==="2h"?2:interval==="3h"?3:0;const {json:rawRows,version}=await upstream(market,"klines","?symbol="+encodeURIComponent(symbol)+"&interval="+(groupedHours?"1h":interval)+"&limit="+(groupedHours?300*groupedHours:historyLimit)+historyQuery);const rows=groupedHours&&Array.isArray(rawRows)?groupHourlyCandles(rawRows,groupedHours):rawRows;if(!Array.isArray(rows))throw new Error("Réponse bougies invalide");return json(res,200,{market,symbol,interval,version,candles:rows.map(x=>({time:Math.floor(Number(x[0])/1000),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[5])})).filter(x=>x.time>0&&x.close>0)})}if(req.method==="GET"&&url.pathname==="/grid-lab/aster-diagnostic")return await gridLabAsterDiagnostic(res);if(req.method==="GET"&&url.pathname==="/api/aster/credentials")return json(res,200,credentialStatus());
if(req.method==="POST"&&url.pathname==="/api/aster/credentials"){const data=await body(req);if(!addressOK(data.userAddress)||!addressOK(data.agentAddress)||!agentKeyOK(data.agentPrivateKey))return json(res,400,{error:"Adresse principale, adresse Agent ou clé privée API Wallet invalide."});if(data.userAddress.toLowerCase()===data.agentAddress.toLowerCase())return json(res,400,{error:"Le portefeuille principal et l'Agent doivent être distincts."});if(!credentialKey)return json(res,503,{error:"Chiffrement des identifiants non configuré sur le serveur."});try{verifyAgent(data)}catch(e){return json(res,400,{error:String(e.message)})}writeCredentials({userAddress:data.userAddress,agentAddress:data.agentAddress,agentPrivateKey:data.agentPrivateKey.replace(/^0x/,""),createdAt:new Date().toISOString()});return json(res,200,credentialStatus())}
if(req.method==="DELETE"&&url.pathname==="/api/aster/credentials"){if(fs.existsSync(credentialFile))fs.unlinkSync(credentialFile);return json(res,200,credentialStatus())}
if(req.method==="POST"&&url.pathname==="/api/aster/connection-test"){const status=credentialStatus();if(!status.configured)return json(res,400,{error:"Renseigner l'API Wallet avant le test."});try{const creds=readCredentials();verifyAgent(creds);const checks={};for(const [market,endpoint] of [["spot","account"],["futures","balance"]]){try{const data=await signedGet(market,endpoint,creds);checks[market]={ok:true,balances:market==="spot"?(Array.isArray(data?.balances)?data.balances.filter(x=>Number(x.free||0)+Number(x.locked||0)>0).map(x=>({asset:x.asset,free:x.free,locked:x.locked})):[]):Array.isArray(data)?data.filter(x=>Number(x.balance||0)!==0).map(x=>({asset:x.asset,balance:x.balance,availableBalance:x.availableBalance})):[]}}catch(err){checks[market]={ok:false,error:String(err.message||err).slice(0,180)}}}const ok=checks.spot.ok&&checks.futures.ok;return json(res,200,{...status,accountVerified:ok,spotTradingReady:false,futuresTradingReady:false,liveTradingEnabled:false,checks,checkedAt:new Date().toISOString(),message:ok?"Authentification Aster Spot et Futures réussie en lecture seule. Aucun ordre envoyé.":"Connexion partielle ou refusée par Aster : vérifier les détails Spot et Futures. Aucun ordre envoyé."})}catch(err){return json(res,400,{...status,accountVerified:false,error:String(err.message||err).slice(0,180)})}}

if(req.method==="GET"&&url.pathname==="/api/assets"){const status=credentialStatus();if(!status.configured)return json(res,200,{connected:false,reason:status.error||"API Wallet non configurée",assets:[],futuresBalances:[],futuresPositions:[],checks:{}});try{const creds=readCredentials();verifyAgent(creds);const result=await Promise.allSettled([signedGet("spot","account",creds),signedGet("futures","balance",creds),signedGet("futures","positionRisk",creds)]);const checks={};for(let i=0;i<3;i++){const key=["spot","futures","positions"][i];checks[key]=result[i].status==="fulfilled"?{ok:true}:{ok:false,error:String(result[i].reason?.message||result[i].reason).slice(0,180)}}const spot=result[0].status==="fulfilled"?result[0].value:null,futures=result[1].status==="fulfilled"?result[1].value:null,positions=result[2].status==="fulfilled"?result[2].value:null;const assets=Array.isArray(spot?.balances)?spot.balances.filter(x=>Number(x.free||0)+Number(x.locked||0)!==0).map(x=>({asset:x.asset,free:x.free,locked:x.locked})):[];const futuresBalances=Array.isArray(futures)?futures.filter(x=>Number(x.balance||0)!==0||Number(x.crossWalletBalance||0)!==0).map(x=>({asset:x.asset,balance:x.balance,availableBalance:x.availableBalance,crossWalletBalance:x.crossWalletBalance,crossUnPnl:x.crossUnPnl})):[];const futuresPositions=Array.isArray(positions)?positions.filter(x=>Number(x.positionAmt||0)!==0).map(x=>({symbol:x.symbol,positionAmt:x.positionAmt,entryPrice:x.entryPrice,markPrice:x.markPrice,unRealizedProfit:x.unRealizedProfit,liquidationPrice:x.liquidationPrice,leverage:x.leverage,positionSide:x.positionSide,isolatedMargin:x.isolatedMargin})):[];const needed=[...new Set([...assets,...futuresBalances].map(x=>x.asset).filter(x=>x!=="USDT"&&/^[A-Z0-9]{2,18}$/.test(x)))];const priceResult=await Promise.allSettled(needed.map(async asset=>{const {json}=await upstream("spot","ticker/price","?symbol="+encodeURIComponent(asset+"USDT"));const price=Number(json?.price);if(!Number.isFinite(price)||price<=0)throw Error("Cours indisponible");return {asset,price}}));const prices={USDT:1},priceErrors=[];for(let i=0;i<needed.length;i++){if(priceResult[i].status==="fulfilled")prices[needed[i]]=priceResult[i].value.price;else priceErrors.push(needed[i])}const spotAssets=assets.map(x=>({...x,quantity:Number(x.free||0)+Number(x.locked||0),priceUsd:prices[x.asset]??null,valueUsd:prices[x.asset]===undefined?null:(Number(x.free||0)+Number(x.locked||0))*prices[x.asset]}));const futuresAssets=futuresBalances.map(x=>({...x,priceUsd:prices[x.asset]??null,valueUsd:prices[x.asset]===undefined?null:Number(x.balance||0)*prices[x.asset]}));const sumKnown=items=>items.reduce((v,x)=>v+(x.valueUsd??0),0);const complete=items=>items.every(x=>x.valueUsd!==null);const spotTotal=checks.spot.ok&&complete(spotAssets)?sumKnown(spotAssets):null;const futuresWalletTotal=checks.futures.ok&&complete(futuresAssets)?sumKnown(futuresAssets):null;const unrealizedPnl=checks.positions.ok?futuresPositions.reduce((v,x)=>v+Number(x.unRealizedProfit||0),0):null;const futuresEquity=futuresWalletTotal!==null&&unrealizedPnl!==null?futuresWalletTotal+unrealizedPnl:null;const connected=checks.spot.ok||checks.futures.ok||checks.positions.ok;return json(res,200,{connected,mode:"read-only",reason:connected?"Lecture authentifiée Aster réussie":"Aucun marché authentifié",checks,assets:spotAssets,futuresBalances:futuresAssets,futuresPositions,valuation:{currency:"USD (approximation via cours USDT)",prices,priceErrors,spotTotalUsd:spotTotal,futuresWalletUsd:futuresWalletTotal,futuresUnrealizedPnlUsd:unrealizedPnl,futuresEquityUsd:futuresEquity,totalEquityUsd:spotTotal!==null&&futuresEquity!==null?spotTotal+futuresEquity:null},realTradingEnabled:false})}catch(err){return json(res,200,{connected:false,reason:String(err.message||err).slice(0,180),assets:[],futuresBalances:[],futuresPositions:[],checks:{}})}}if(req.method==="POST"&&url.pathname==="/api/grid/start"){const data=await body(req);if(data.mode==="live")return json(res,403,{error:"Trading réel non configuré : nouvelle clé API, signature V3 et tests de sécurité obligatoires."});if(data.market==="futures")return json(res,403,{error:"GRID Futures réelle et virtuelle indisponible tant que le moteur long/short et la marge ne sont pas implémentés."});if(!validSymbol("spot",data.symbol||"BTCUSDT")&&!((data.symbol||"BTCUSDT")==="BTCUSDT"&&catalog.spot.length===0))return json(res,400,{error:"Paire Spot non disponible sur Aster."});const c=Object.fromEntries(["capital","levels","rangePct","allocationPct","minOrder","maxOrder","feeBps"].map(k=>[k,Number(data[k]??defaultConfig()[k])]));if(data.lowerPrice!=null||data.upperPrice!=null){c.lowerPrice=Number(data.lowerPrice);c.upperPrice=Number(data.upperPrice)}if(!isValidConfig(c))return json(res,400,{error:"Paramètres invalides, minimum d'ordre incompatible avec les niveaux."});if(state.running)return json(res,409,{error:"GRID déjà active"});if(data.resume===true){if(!state.reference)return json(res,409,{error:"Aucune simulation à reprendre"});if(data.symbol&&data.symbol!==state.symbol)return json(res,400,{error:"La paire de reprise doit être identique"});gridRevision++;state.running=true;save();return json(res,200,account())}const symbol=data.symbol||"BTCUSDT",revision=gridRevision;const quote=await upstream("spot","ticker/price","?symbol="+encodeURIComponent(symbol));if(revision!==gridRevision)return json(res,409,{error:"La simulation a changé pendant le chargement du cours. Relancez la commande si nécessaire."});const startPrice=Number(quote.json.price);if(!Number.isFinite(startPrice)||startPrice<=0)return json(res,503,{error:"Prix de la paire "+symbol+" indisponible : démarrage refusé."});gridRevision++;lastQuoteAt.spot=null;state=paper.initialize(symbol,c,startPrice);save();return json(res,200,account())}if(req.method==="POST"&&url.pathname==="/api/grid/stop"){gridRevision++;state.running=false;save();return json(res,200,account())}if(req.method==="POST"&&url.pathname==="/api/grid/reset"){gridRevision++;lastQuoteAt.spot=null;state=initial();save();return json(res,200,account())}json(res,404,{error:"Route introuvable"})}catch(e){console.error("API:",e.message);json(res,502,{error:String(e.message||e).slice(0,250)})}});
function selfTest(){const checks=[];const test=(name,fn)=>{try{fn();checks.push({name,ok:true})}catch(err){checks.push({name,ok:false,error:String(err.message||err)})}};
test("JavaScript dashboard",()=>{new (require("node:vm").Script)(dashboardJS.toString("utf8"));new (require("node:vm").Script)(connectionJS.toString("utf8"))});
test("Champs connexion Aster",()=>{for(const id of ["api-form","userAddress","agentAddress","agentPrivateKey","save-api","test-api","delete-api","gridSymbol"])if(!ui.toString("utf8").includes('id="'+id+'"'))throw Error("Champ manquant "+id)});
test("Clé chiffrement Railway",()=>{if(!credentialKey||credentialKey.length!==32)throw Error("Clé chiffrement absente")});
test("AES-256-GCM",()=>{const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv("aes-256-gcm",credentialKey,iv),sample=Buffer.from("selftest");const ciphertext=Buffer.concat([cipher.update(sample),cipher.final()]),dec=crypto.createDecipheriv("aes-256-gcm",credentialKey,iv);dec.setAuthTag(cipher.getAuthTag());const plaintext=Buffer.concat([dec.update(ciphertext),dec.final()]);if(!plaintext.equals(sample))throw Error("AES roundtrip")});
test("Validation adresse Agent",()=>{if(!addressOK("0x"+"1".repeat(40))||addressOK("0x123")||!agentKeyOK("a".repeat(64)))throw Error("Validation incorrecte")});
const ok=checks.every(x=>x.ok);console.log("SELFTEST",JSON.stringify({ok,checks}));return {ok,checks:checks.map(x=>({name:x.name,ok:x.ok}))}}
const startupTest=selfTest();
async function reportDedicatedAccountStatus() {
  const dedicated=process.env.ASTER_DEDICATED_ACCOUNT;
  if (!addressOK(dedicated)) return;
  let status="unavailable";
  try {
    const credentials=readCredentials();
    if (!credentials) status="missing";
    else if (credentials.userAddress.toLowerCase()!==dedicated.toLowerCase()) status="mismatch";
    else {
      status="matched_read_failed";
      const balance=await signedGet("futures","balance",credentials);
      if (Array.isArray(balance)) {
        status="matched_read_verified";
        const [mode,positionMode,positions,orders,metadata,quote]=await Promise.all([
          signedGet("futures","multiAssetsMargin",credentials),
          signedGet("futures","positionSide/dual",credentials),
          signedGet("futures","positionRisk",credentials),
          signedGet("futures","openOrders",credentials),
          upstream("futures","exchangeInfo"),
          upstream("spot","ticker/price","?symbol=BTCUSDT"),
        ]);
        const btcPrice=Number(quote.json?.price);
        if (!Array.isArray(positions) || !Array.isArray(orders) || !(btcPrice>0 && Number.isFinite(btcPrice))) {
          console.info("Aster pilot checks: données insuffisantes.");
        } else {
          const blockers=[
            ...btcMarginBlockers(mode,metadata.json),
            ...futuresWalletBlockers({balances:balance,positions,orders,positionMode,assetPrices:await futuresAssetPrices(balance,btcPrice),symbol:"HYPEUSDT",leverage:300}),
          ];
          console.info("Aster pilot checks:",blockers.length?blockers.join(" | "):"contrôles en lecture seule réussis");
        }
      }
    }
  } catch {
    console.info("Aster pilot checks: au moins une lecture Aster a échoué.");
  }
  console.info("Aster dedicated account status:",status);
}

void reportDedicatedAccountStatus();
void refreshCatalog();setInterval(refreshCatalog,1800000);server.listen(PORT,"0.0.0.0",()=>console.log("HyperBot Aster 24/7 (paper only) listening :"+PORT));void tick();setInterval(tick,15000);