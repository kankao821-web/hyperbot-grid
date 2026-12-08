
(() => {
"use strict";
const e=id=>document.getElementById(id),fmt=(n,d=2)=>Number(n).toLocaleString("fr-FR",{minimumFractionDigits:d,maximumFractionDigits:d}),currency=n=>fmt(n)+" USDT";
let chart=null,series=null,averages=[],macdSeries=[],volumeSeries=null,currentCandles=[],marketPending=null,chartPending=null,lastGrid=null;
let renderedChartKey=null, priceLines=[];
let draftDirty=false, previewLines=[], previewKey=null, pendingAutoFill=null;
const priceKeys=["lowerPrice","upperPrice"];
const configKeys=["capital","levels","rangePct","allocationPct","minOrder","maxOrder","feeBps","lowerPrice","upperPrice"];
const pairLabel = symbol => symbol.replace(/USDT$/, "/USDT");
const pricePrecision = price => Math.min(10, Math.max(2, 4 - Math.floor(Math.log10(Math.abs(price) || 1))));
const formatPrice = price => fmt(price, pricePrecision(price));
const marketKey = () => e("market").value + ":" + e("symbol").value;
const chartKey = () => marketKey() + ":" + e("interval").value;

function selectPair(select, symbol) {
  if (!Array.from(select.options).some(option => option.value === symbol)) {
    select.add(new Option(pairLabel(symbol), symbol));
  }
  select.value = symbol;
}

function draftConfig() {
  return Object.fromEntries(configKeys.map(key => {
    const value=String(e(key).value).trim();
    if (!priceKeys.includes(key)) return [key,value===""?NaN:Number(value)];
    const decimal=/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/;
    return [key,value===""?null:decimal.test(value)?Number(value.replace(",",".")):NaN];
  }));
}

function loadGridConfig(state) {
  for (const key of configKeys) e(key).value=state.config[key]??"";
  selectPair(e("gridSymbol"),state.symbol);
}

function renderPreview() {
  const engine=window.PaperGrid;
  if (!engine) return;
  const config=draftConfig(), symbol=e("gridSymbol").value;
  const matches=marketKey()==="spot:"+symbol && renderedChartKey===chartKey();
  const candles=matches ? currentCandles.slice(0,-1).filter(c=>Number.isFinite(c.close)&&c.close>0) : [];
  const valid=engine.valid(config);
  const hasBounds=config.lowerPrice!=null||config.upperPrice!=null;
  e("rangePct").disabled=hasBounds;
  e("fill-range").disabled=matches&&!candles.length;
  e("fill-range").textContent=matches?"Remplir automatiquement":"Remplir depuis le Spot";
  e("restore-grid").hidden=!draftDirty||!lastGrid?.reference;
  e("preview-title").textContent="Aperçu · "+pairLabel(symbol);
  e("preview-budget").textContent=valid ? "Capital "+currency(config.capital)+" · "+currency(engine.budget({config}))+" par ordre" : "";
  if (!matches || previewKey!==renderedChartKey) previewLines=[];
  const geometryValid=engine.validGeometry(config);
  const anchor=candles.at(-1)?.close;
  if (geometryValid && anchor) {
    previewKey=renderedChartKey;
    if (config.lowerPrice!=null) {
      const distance=(config.upperPrice-config.lowerPrice)/config.levels;
      previewLines=Array.from({length:config.levels+1},(_,index)=>({
        price:index===config.levels?config.upperPrice:config.lowerPrice+distance*index,
        title:index===0?"Prix bas":index===config.levels?"Prix haut":"",
        color:(config.lowerPrice+distance*index)<anchor?"#45dbb1":"#f47787",
      }));
    } else {
      const {buy,reference,sell}=engine.triggers({config,reference:anchor});
      previewLines=[
        {price:buy,title:"Achat simulé",color:"#45dbb1"},
        {price:reference,title:"Référence simulée",color:"#e8bf74"},
        {price:sell,title:"Vente simulée",color:"#f47787"},
      ];
    }
  }
  if (valid && anchor) {
    const buy=config.lowerPrice==null ? engine.triggers({config,reference:anchor}).buy : config.lowerPrice;
    const next=config.lowerPrice==null ? anchor : buy+(config.upperPrice-buy)/config.levels;
    const feeRate=config.feeBps/10000;
    const cycleRate=(entry,exit)=>100*((exit/entry)*(1-feeRate)-1-feeRate)/(1+feeRate);
    const best=cycleRate(buy,next);
    const worst=config.lowerPrice==null ? best : cycleRate(config.upperPrice-(next-buy),config.upperPrice);
    const pct=value=>(value>0?"+":"")+fmt(value)+" %";
    e("preview-budget").textContent+=" · Net par achat-revente "+(worst===best ? pct(best) : pct(worst)+" à "+pct(best));
    const requested=Number(e("backtest-window").value);
    const history=requested>0 ? candles.slice(-requested) : candles;
    if (history.length<2 || history.length<requested) {
      e("preview-result").textContent="Historique insuffisant pour cette fenêtre. Réduis le nombre de bougies ou change l’unité du graphique.";
    } else {
      const result=engine.replay(symbol,config,history);
      const sign=result.pnl>0?"+":"";
      const date=candle=>new Date(candle.time*1000).toLocaleString("fr-FR");
      e("preview-result").textContent=sign+currency(result.pnl)+" ("+pct(100*result.pnl/config.capital)+") · "+result.orders+" ordres simulés · Frais "+currency(result.fees)+" · "+history.length+" bougies · "+date(history[0])+" → "+date(history.at(-1));
    }
  } else {
    const amount=engine.budget({config});
    let message="Vérifie le capital et les options avancées.";
    if (!geometryValid) {
      if (hasBounds && !(config.lowerPrice>0 && config.upperPrice>config.lowerPrice)) {
        message="Saisis deux prix positifs, avec un prix haut supérieur au prix bas.";
      } else if (!Number.isInteger(config.levels)||config.levels<2||config.levels>30) {
        message="Saisis un nombre entier de grilles entre 2 et 30.";
      } else {
        message="Vérifie l’amplitude dans les options avancées.";
      }
      if (previewLines.length) message+=" Dernier tracé conservé.";
    }
    else if (valid) message="Affiche la paire Spot du robot pour obtenir la simulation.";
    else if (amount<config.minOrder) {
      const required=Math.ceil(config.minOrder*config.levels*100/config.allocationPct);
      message=currency(amount)+" par ordre, minimum "+currency(config.minOrder)+". Capital requis : "+currency(required)+".";
    }
    e("preview-result").textContent=message;
  }
  const period=candles.length ? candles.length+" clôtures de "+e("interval").value+" · " : "";
  const outside=anchor&&geometryValid&&hasBounds&&(anchor<config.lowerPrice||anchor>config.upperPrice);
  e("preview-note").textContent=(outside?"Dernière clôture hors de la fourchette. ":"")+period+"Simulation historique aux clôtures, frais inclus. "+(lastGrid?.reference&&draftDirty?"Aperçu des nouveaux réglages. Réinitialise puis démarre pour les appliquer.":"");
}

function editDraft() {
  draftDirty=true;
  syncChartToGrid();
}

function currentGridLines() {
  if (e("market").value==="futures") {
    if (renderedChartKey!==chartKey()) return [];
    const price=currentCandles.at(-1)?.close;
    const lower=e("perp-low").value===""?price*0.97:e("perp-low").valueAsNumber;
    const upper=e("perp-high").value===""?price*1.03:e("perp-high").valueAsNumber;
    const levels=e("perp-levels").valueAsNumber;
    if (!(lower>0 && upper>lower && Number.isInteger(levels) && levels>=2 && levels<=Number(e("perp-levels").max) && price>0)) return [];
    return Array.from({length:levels+1},(_,index)=>{
      const level=lower+(upper-lower)*index/levels;
      return {
        price:level,
        title:index===0?"Borne basse":index===levels?"Borne haute":"",
        color:level<price?"#45dbb1":"#f47787",
      };
    });
  }
  if ((draftDirty||!lastGrid?.reference) && marketKey()==="spot:"+e("gridSymbol").value) return previewLines;
  if (marketKey() !== "spot:" + lastGrid?.symbol || !lastGrid.gridTriggers) return [];
  const { buy, reference, sell } = lastGrid.gridTriggers;
  return [
    { price: buy, title: "Achat", color: "#45dbb1" },
    { price: reference, title: "Référence", color: "#e8bf74" },
    { price: sell, title: "Vente", color: "#f47787" },
  ].filter(line=>line.price!=null);
}

function chartScale(original) {
  const info=original();
  if (!e("fit-grid").checked || !info?.priceRange) return info;
  const prices=currentGridLines().map(line=>line.price);
  return {...info,priceRange:{
    minValue:Math.min(info.priceRange.minValue,...prices),
    maxValue:Math.max(info.priceRange.maxValue,...prices),
  }};
}

function drawGridLines() {
  renderPreview();
  const lines = currentGridLines();
  e("grid-levels").textContent = lines.filter(line=>line.title).map(line => line.title + " " + formatPrice(line.price)).join(" · ");
  if (renderedChartKey !== chartKey()) return;
  if (chart && series) {
    for (const line of priceLines) series.removePriceLine(line);
    priceLines = lines.map(line => series.createPriceLine({ ...line, lineWidth: 1, lineStyle: 1, axisLabelVisible: !!line.title }));
  } else if (currentCandles.length) {
    fallback(currentCandles);
  }
}

function refreshSelection() {
  if (renderedChartKey !== chartKey()) {
    if (chart) chart.remove();
    chart = null;
    priceLines = [];
    renderedChartKey = null;
    currentCandles = [];
    e("fallback").style.display = "none";
    e("chart-info").textContent = "Chargement de " + pairLabel(e("symbol").value) + "…";
    e("price").textContent = "—";
    e("change").textContent = "—";
    e("price-market").textContent = pairLabel(e("symbol").value);
  }
  void refreshMarket();
  void refreshChart();
}

function syncChartToGrid() {
  const before = chartKey();
  if (e("follow-grid").checked) {
    e("market").value = "spot";
    selectPair(e("symbol"), lastGrid?.reference && !draftDirty ? lastGrid.symbol : e("gridSymbol").value || "BTCUSDT");
  }
  if (chartKey() !== before) { updateGridPanel(); refreshSelection(); }
  drawGridLines();
}

const priorityPairs = ["BTCUSDT", "ASTERUSDT", "HYPEUSDT", "ETHUSDT", "LTCUSDT"];

function marketOptions(pairs) {
  const rank = symbol => {
    const index = priorityPairs.indexOf(symbol);
    return index === -1 ? priorityPairs.length : index;
  };
  return [...pairs].sort((a, b) => rank(a.symbol) - rank(b.symbol))
    .map(pair => new Option(pairLabel(pair.symbol), pair.symbol));
}

const chartPairs = {spot: [], futures: []};
const favorites = new Set();
try {
  const saved = JSON.parse(localStorage.getItem("aster-chart-favorites") || "[]");
  if (Array.isArray(saved)) saved.filter(value => typeof value === "string").forEach(value => favorites.add(value));
} catch {}

function renderChartPairs() {
  const market = e("market").value;
  const select = e("symbol"), selected = select.value;
  const search = e("pair-search").value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const order = e("pair-order").value;
  const pairs = chartPairs[market].filter(pair => pair.symbol.includes(search) &&
    (order !== "favorites" || favorites.has(market + ":" + pair.symbol)));
  pairs.sort((a, b) => {
    const byName = a.symbol.localeCompare(b.symbol);
    return order === "volume" ? (b.volume24h ?? -1) - (a.volume24h ?? -1) || byName : byName;
  });
  const options = pairs.map(pair => {
    const star = favorites.has(market + ":" + pair.symbol) ? "★ " : "";
    const volume = pair.volume24h == null ? "" : " · " +
      pair.volume24h.toLocaleString("fr-FR", {notation:"compact", maximumFractionDigits:1}) + " USDT";
    return new Option(star + pairLabel(pair.symbol) + volume, pair.symbol);
  });
  if (selected && !pairs.some(pair => pair.symbol === selected)) {
    options.unshift(new Option(pairLabel(selected) + " (graphique actuel)", selected));
  }
  select.replaceChildren(...options);
  if (selected) select.value = selected;
  const starred = favorites.has(market + ":" + select.value);
  const button = e("pair-favorite");
  button.disabled = !chartPairs[market].some(pair => pair.symbol === select.value);
  button.ariaPressed = String(starred);
  button.textContent = starred ? "★ Retirer des favoris" : "☆ Ajouter aux favoris";
  e("pair-count").textContent = pairs.length ? pairs.length + " paire(s)" : "Aucune paire dans ce filtre";
}

async function loadSymbols(market = e("market").value) {
  try {
    const d = await api("/api/symbols?market=" + market);
    if (market !== "spot" && market !== e("market").value) return;
    if (!d.all.length) {
      e("diag").textContent = "Catalogue Aster indisponible : " + (d.error || "aucune paire");
      return;
    }
    if (market === "spot") {
      const grid = e("gridSymbol");
      const configured = lastGrid?.reference && !draftDirty ? lastGrid.symbol : grid.value;
      grid.replaceChildren(...marketOptions(d.all));
      selectPair(grid, configured || "BTCUSDT");
    }
    if (market !== e("market").value) return;
    const select = e("symbol");
    const selected = select.value;
    select.replaceChildren(...marketOptions(d.all));
    chartPairs[market] = d.all;
    const followed = e("follow-grid").checked && market === "spot";
    selectPair(select, followed || d.all.some(pair => pair.symbol === selected) ? selected : select.options[0].value);
    syncChartToGrid();
    renderChartPairs();
    if (selected !== select.value) refreshSelection();
  } catch (err) {
    errorMessage(err, "diag");
  }
}

async function api(path,options){const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),14000);try{const r=await fetch(path,{...options,signal:ctl.signal,headers:{"accept":"application/json",...(options?.body?{"content-type":"application/json"}:{})},cache:"no-store"});const data=await r.json();if(!r.ok)throw Error(data.error||"HTTP "+r.status);return data}finally{clearTimeout(timer)}}
function errorMessage(err,target="grid-msg"){e(target).textContent="✕ "+err.message;e(target).style.color="#ff99a5"}
async function refreshState(){try{const s=await api("/api/state");lastGrid=s;const base=s.symbol.replace(/USDT$/,"");e("nav-assets").textContent="USDT + "+base+" valorisés";e("trade-quantity").textContent="Quantité ("+base+")";e("cloud-status").textContent=s.marketError?"● Prix indisponible":"● Serveur opérationnel";e("cloud-status").style.color=s.marketError?"#f3bb72":"#80e2c6";e("bot-state").textContent=s.running?"ACTIF 24 H/24":"ARRÊTÉ";e("bot-state").style.color=s.running?"#58deb9":"#b0c4dc";e("usdt").textContent=fmt(s.usdt);e("btc").textContent=fmt(s.btc,6);const assetLabel=e("base-asset-label");if(assetLabel)assetLabel.textContent=(s.symbol||"BTCUSDT").replace(/USDT$/,"")+" virtuel";e("reference").textContent=s.reference?formatPrice(s.reference):"—";e("step").textContent=s.config?.lowerPrice!=null?formatPrice((s.config.upperPrice-s.config.lowerPrice)/s.config.levels)+" USDT":fmt(s.stepPct,2)+" %";e("nav").textContent=currency(s.nav);const pnl=e("pnl");pnl.textContent=(s.pnl>=0?"+":"")+currency(s.pnl);pnl.className="stat "+(s.pnl>=0?"green":"red");e("reset").textContent=s.reference?"↺ Réinitialiser la simulation":"↺ Réinitialiser les réglages";e("start").disabled=s.running;e("start").textContent=s.reference?"▶ Reprendre la simulation":"▶ Démarrer la simulation";e("stop").disabled=!s.running;if(s.reference&&!draftDirty)loadGridConfig(s);e("grid-msg").textContent=!s.running&&s.reference?"Simulation en pause. Clique sur Reprendre, ou Réinitialiser pour appliquer de nouveaux réglages.":s.running?"Simulation active sur le serveur Railway.":"Modifie les paramètres, puis clique sur Démarrer.";syncChartToGrid();e("trade-count").textContent=s.trades.length+" dernières opérations";e("trades").innerHTML=s.trades.length?s.trades.map(t=>'<tr><td>'+new Date(t.at).toLocaleString("fr-FR")+'</td><td class="'+(t.side==="BUY"?"green":"red")+'">'+(t.side==="BUY"?"ACHAT":"VENTE")+(t.seed?" initial":"")+'</td><td>'+formatPrice(t.price)+'</td><td>'+fmt(t.qty,7)+'</td><td>'+fmt(t.notional,2)+'</td><td>'+fmt(t.fee,3)+'</td></tr>').join(""):'<tr><td colspan="6" class="muted">Aucune transaction virtuelle.</td></tr>';}catch(err){e("cloud-status").textContent="● Serveur indisponible";errorMessage(err,"diag")}}
async function refreshMarket(){const key=marketKey();if(marketPending?.key===key)return;const request={key};marketPending=request;try{const [market,symbol]=key.split(":");const data=await api("/api/market?market="+market+"&symbol="+symbol);if(marketPending!==request||marketKey()!==key)return;e("price").textContent=formatPrice(data.price)+" USDT";e("price-market").textContent=pairLabel(symbol)+" · "+(market==="spot"?"Spot":"Perpétuel")+" · API Aster "+data.version;const ch=e("change");ch.textContent=(data.changePct>=0?"+":"")+fmt(data.changePct,2)+" %";ch.className="stat "+(data.changePct>=0?"green":"red");e("last-refresh").textContent=new Date(data.at).toLocaleTimeString("fr-FR")}catch(err){if(marketPending===request&&marketKey()===key)e("price-market").textContent=pairLabel(e("symbol").value)+" · "+err.message}finally{if(marketPending===request)marketPending=null}}
function fallback(data){const canvas=e("fallback");canvas.style.display="block";const root=e("chart");const dpr=window.devicePixelRatio||1,w=root.clientWidth,h=root.clientHeight;canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);const c=canvas.getContext("2d");c.setTransform(dpr,0,0,dpr,0,0);c.clearRect(0,0,w,h);const pts=backtestMode?data:data.slice(-90);if(!pts.length)return;const lines=currentGridLines(),levels=e("fit-grid").checked?lines.map(line=>line.price):[];const lo=Math.min(...pts.map(x=>x.low),...levels),hi=Math.max(...pts.map(x=>x.high),...levels);const X=i=>52+i*(w-65)/pts.length,Y=v=>20+(hi-v)/(hi-lo||1)*(h-60);for(let j=0;j<5;j++){const y=20+j*(h-60)/4;c.strokeStyle="#2b3a50";c.beginPath();c.moveTo(50,y);c.lineTo(w-8,y);c.stroke();c.fillStyle="#aabbd0";c.font="11px system-ui";c.textAlign="right";c.fillText(formatPrice(hi-(hi-lo)*j/4),46,y+3)}pts.forEach((p,i)=>{let x=X(i),up=p.close>=p.open;c.strokeStyle=up?"#4cddad":"#ef778a";c.fillStyle=c.strokeStyle;c.beginPath();c.moveTo(x,Y(p.high));c.lineTo(x,Y(p.low));c.stroke();const y1=Y(Math.max(p.open,p.close)),y2=Y(Math.min(p.open,p.close));c.fillRect(x-2,y1,4,Math.max(1,y2-y1))});if(backtestMode) {
  const indexByTime=new Map(pts.map((point,index)=>[point.time,index]));
  for(const marker of reportMarkers()) {
    const index=indexByTime.get(marker.time);
    if(index===undefined)continue;
    const point=pts[index], above=marker.position==="aboveBar";
    c.fillStyle=marker.color;
    c.textAlign="center";
    c.fillText(marker.shape==="arrowUp"?"▲":marker.shape==="arrowDown"?"▼":"◆",X(index),Y(above?point.high:point.low)+(above?-6:13));
  }
}for(const line of lines){if(line.price<lo||line.price>hi)continue;const y=Y(line.price);c.strokeStyle=line.color;c.setLineDash([5,4]);c.beginPath();c.moveTo(50,y);c.lineTo(w-8,y);c.stroke();c.setLineDash([])}for(let i=0;i<4;i++){const idx=Math.floor(i*(pts.length-1)/3);c.fillStyle="#9aacc1";c.textAlign="center";c.fillText(new Date(pts[idx].time*1000).toLocaleDateString("fr-FR",{day:"2-digit",month:"2-digit",year:"numeric"}),X(idx),h-15)}}
function macdData(candles) {
  let fast=candles[0].close, slow=fast, signal=0;
  return candles.map(({time,close})=>{
    fast+=(close-fast)*2/13;
    slow+=(close-slow)*2/27;
    const macd=fast-slow;
    signal+=(macd-signal)*2/10;
    return {time,macd,signal,histogram:macd-signal};
  }).slice(33);
}
async function refreshChart(){const key=chartKey(), identity=chartIdentity();if(backtestMode&&reportData?.identity!==identity)e("backtest-report").hidden=true;if(chartPending?.identity===identity)return;const request={identity};chartPending=request;try{const [market,chartSymbol,interval]=key.split(":");
const period=backtestMode?backtestPeriod():null;
const symbol=period&&market==="spot"?e("gridSymbol").value:chartSymbol;
const d=period?{candles:await datedCandles(market,symbol,period),version:"Backtest "+e("period-start").value+" → "+e("period-end").value}:await api("/api/candles?market="+market+"&symbol="+symbol+"&interval="+interval);if(chartPending!==request||chartIdentity()!==identity)return;const firstView=renderedChartIdentity!==identity||!chart;renderedChartIdentity=identity;currentCandles=d.candles;renderedChartKey=key;if(!currentCandles.length)throw Error("Aucune bougie retournée");const lib=window.LightweightCharts;let advanced=false;try{if(lib){if(!chart){chart=lib.createChart(e("chart"),{autoSize:true,layout:{background:{type:"solid",color:"#14161a"},textColor:"#a6bdd1"},grid:{vertLines:{color:"#252932"},horzLines:{color:"#252932"}},timeScale:{timeVisible:true,secondsVisible:false,borderColor:"#33506a"},rightPriceScale:{borderColor:"#33506a"}});chartMarkers=null;series=chart.addSeries(lib.CandlestickSeries,{upColor:"#45dbb1",downColor:"#f47787",wickUpColor:"#45dbb1",wickDownColor:"#f47787",borderVisible:false});averages=[[7,"#a78bfa"],[30,"#f4ca59"],[99,"#54a9ff"]].map(([period,color])=>({period,line:chart.addSeries(lib.LineSeries,{color,lineWidth:1,priceLineVisible:false,lastValueVisible:false})}));macdSeries=[[lib.HistogramSeries,"histogram","#64748b"],[lib.LineSeries,"macd","#54a9ff"],[lib.LineSeries,"signal","#f4ca59"]].map(([type,key,color])=>({key,line:chart.addSeries(type,{color,priceLineVisible:false,lastValueVisible:false},1)}));volumeSeries=chart.addSeries(lib.HistogramSeries,{priceFormat:{type:"volume"},priceScaleId:"",lastValueVisible:false,priceLineVisible:false});volumeSeries.priceScale().applyOptions({scaleMargins:{top:.8,bottom:0}})}const precision=pricePrecision(currentCandles.at(-1).close);series.applyOptions({priceFormat:{type:"price",precision,minMove:10**-precision},autoscaleInfoProvider:chartScale});series.setData(currentCandles.map(x=>({time:x.time,open:x.open,high:x.high,low:x.low,close:x.close})));volumeSeries.setData(currentCandles.map(x=>({time:x.time,value:x.volume,color:x.close>=x.open?"#245f55":"#6c3b4b"})));for(const {period,line} of averages)line.setData(currentCandles.slice(period-1).map(({time},index)=>({time,value:currentCandles.slice(index,index+period).reduce((sum,candle)=>sum+candle.close,0)/period})));const momentum=macdData(currentCandles);for(const {key,line} of macdSeries)line.setData(momentum.map(point=>({time:point.time,value:point[key]})));if(firstView)chart.timeScale().fitContent();applyChartMarkers();advanced=true;e("fallback").style.display="none"}}catch{chart?.remove();chart=null}
if(pendingAutoFill===key){pendingAutoFill=null;fillRecentRange()}drawGridLines();e("chart-info").textContent=currentCandles.length+" bougies réelles · "+pairLabel(symbol)+" · "+(market==="spot"?"Spot":"Perpétuel")+" · "+(period?.interval||interval)+" · "+d.version+" · "+new Date().toLocaleTimeString("fr-FR")+(advanced?"":" · graphique de secours")}catch(err){if(chartPending===request&&chartIdentity()===identity){errorMessage(err,"chart-info");if(backtestMode){currentCandles=[];renderedChartKey=null;if(series&&chart){series.setData([]);volumeSeries.setData([]);for(const {line} of [...averages,...macdSeries])line.setData([]);applyChartMarkers();}else if(e("fallback").width)fallback([]);}}}finally{if(chartPending===request)chartPending=null}}
async function command(which){if(which==="reset"&&lastGrid&&!lastGrid.reference){
  draftDirty=false;
  pendingAutoFill=null;
  previewLines=[];
  for(const key of configKeys)e(key).value=e(key).defaultValue;
  syncChartToGrid();
  e("grid-msg").textContent="Réglages réinitialisés.";
  return;
}const b=e(which);b.disabled=true;e("grid-msg").style.color="#9baec2";e("grid-msg").textContent="Exécution côté serveur…";try{if(which==="reset"&&!confirm("Réinitialiser la simulation et effacer son historique virtuel ?"))return;const body=which==="start"?JSON.stringify({resume:!!lastGrid?.reference,...(lastGrid?.reference?lastGrid.config:draftConfig()),symbol:lastGrid?.reference?lastGrid.symbol:e("gridSymbol").value,market:"spot",mode:"paper"}):"{}";if(which==="start"&&!lastGrid?.reference&&!window.PaperGrid?.valid(draftConfig()))throw Error("Vérifie les paramètres de la grille avant de démarrer.");await api("/api/grid/"+which,{method:"POST",body});if(which==="start"&&!lastGrid?.reference)draftDirty=false;e("grid-msg").textContent=which==="start"?"Simulation active sur Railway, indépendante de ce navigateur.":which==="stop"?"Robot virtuel arrêté.":"Simulation réinitialisée.";await refreshState()}catch(err){errorMessage(err)}finally{b.disabled=which==="start"?!!lastGrid?.running:which==="stop"?!lastGrid?.running:false}}
e("start").onclick=()=>command("start");e("stop").onclick=()=>command("stop");e("reset").onclick=()=>command("reset");e("refresh").onclick=()=>Promise.all([refreshMarket(),refreshState(),refreshChart()]);
let reportData=null,chartMarkers=null,renderedChartIdentity=null,replayTimer=null;
function pauseBacktestReplay() {
  clearInterval(replayTimer);
  replayTimer=null;
  e("backtest-play").textContent="Rejouer le test";
}
function chartIdentity() {
  const key=chartKey();
  return backtestMode ? [key,e("gridSymbol").value,e("period-start").value,e("period-end").value].join("|") : key;
}
function reportMarkers() {
  if (!backtestMode || reportData?.identity!==chartIdentity()) return [];
  const scenario=reportData.scenarios[Number(e("backtest-scenario").value)];
  const markers=scenario.operations.filter(operation=>["BUY","SELL","TOPUP"].includes(operation.side)).map(operation=>({
    time:operation.time,
    position:operation.side==="BUY"?"belowBar":"aboveBar",
    color:operation.side==="BUY"?"#45dbb1":operation.side==="SELL"?"#f47787":"#e8bf74",
    shape:operation.side==="BUY"?"arrowUp":operation.side==="SELL"?"arrowDown":"circle",
    ...(operation.side==="TOPUP"?{text:"+"+fmt(operation.amount)+" USDT"}:{}),
  }));
  if (scenario.breach!=null) {
    markers.push({time:scenario.breach,position:"aboveBar",color:"#ff8190",shape:"square",text:"Seuil de liquidation"});
  }
  return markers;
}
function applyChartMarkers() {
  const plugin=window.LightweightCharts?.createSeriesMarkers;
  if (chart && series && plugin) {
    if (!chartMarkers) chartMarkers=plugin(series,[]);
    chartMarkers.setMarkers(reportMarkers());
  } else if (currentCandles.length) fallback(currentCandles);
}
function refreshBacktestPeriod() {
  if (!backtestMode) return;
  e("backtest-report").hidden=reportData?.identity!==chartIdentity();
  applyChartMarkers();
  void refreshChart();
}
const backtestTimeZone="Europe/Paris";
const backtestDay=new Intl.DateTimeFormat("fr-FR",{timeZone:backtestTimeZone});
const reportDate=time=>new Date(time*1000).toLocaleString("fr-FR",{timeZone:backtestTimeZone});
function showBacktestReport(symbol,candles,scenarios) {
  reportData={symbol,candles,scenarios,identity:chartIdentity()};
  e("backtest-scenario").replaceChildren(...scenarios.map((scenario,index)=>new Option(scenario.name,String(index))));
  e("backtest-scenario").value=String(scenarios.length-1);
  renderBacktestReport();
  void refreshChart();
}
function renderBacktestReport() {
  pauseBacktestReplay();
  const {symbol,candles,scenarios}=reportData;
  const {name,timeline,operations,pnl,fees,cycles,breach,used}=scenarios[Number(e("backtest-scenario").value)];
  const report=e("backtest-report");
  report.hidden=!backtestMode||reportData.identity!==chartIdentity();
  applyChartMarkers();
  e("backtest-scenario-field").hidden=scenarios.length===1;
  e("backtest-report-title").textContent=pairLabel(symbol)+" · "+name;
  const candleAt=new Map(candles.map(candle=>[candle.time,candle]));
  const timeIndex=new Map(timeline.map((point,index)=>[point.time,index]));
  let peak=timeline[0].equity,drawdown=0;
  for (const point of timeline) {
    peak=Math.max(peak,point.equity);
    if (peak>0) drawdown=Math.max(drawdown,(peak-point.equity)/peak);
  }
  const last=timeline.at(-1);
  const selected=scenarios[Number(e("backtest-scenario").value)];
  renderBotSummary(selected,scenarios);
  const first=timeline[0];
  const comparison=e("backtest-comparison");
  const scale=Math.max(1,first.equity,last.equity);
  comparison.replaceChildren(...[
    ["Départ",first.equity],
    [breach?"Au seuil":"Fin",last.equity],
  ].map(([label,value])=>{
    const row=document.createElement("div"),caption=document.createElement("span");
    const meter=document.createElement("meter"),amount=document.createElement("strong");
    row.className="result-bar";
    caption.textContent=label;
    meter.min=0;
    meter.max=scale;
    meter.value=Math.max(0,value);
    meter.setAttribute("aria-label",label+" "+currency(value));
    amount.textContent=currency(value);
    row.append(caption,meter,amount);
    return row;
  }));
  const buys=operations.filter(operation=>operation.side==="BUY").length;
  const sells=operations.filter(operation=>operation.side==="SELL").length;
  e("backtest-stats").textContent=[
    "Résultat "+currency(pnl)+(first.equity>0?" ("+fmt(pnl/first.equity*100,2)+" %)":""), "Frais "+currency(fees), buys+" achats", sells+" ventes",
    ...(cycles==null?[]:[cycles+" cycles"]), "Baisse maximale "+fmt(drawdown*100)+" %",
    (breach?"Valeur au seuil de liquidation ":"Valeur finale ")+currency(last.equity),
    ...(used==null?[]:["Renforts "+currency(used)]),
    ...(selected.marginAtBreach?[
      "Arrêt du scénario le "+reportDate(breach)+" (Paris)",
      "BTC retenu en garantie "+currency(selected.marginAtBreach.btcCollateral),
      "Marge après renforts "+currency(selected.marginAtBreach.equity),
      "Maintenance requise "+currency(selected.marginAtBreach.maintenance),
    ]:[]),
    ...(last.spent==null?[]:["Achats BTC "+currency(last.spent),"Gains conservés "+currency(last.retained),"Budget BTC en attente "+currency(last.pending)]),
  ].join(" · ");
  const plots=e("backtest-plots");
  plots.replaceChildren();
  const cursor=e("backtest-cursor");
  cursor.max=String(timeline.length-1);
  const cursors=[];
  const setCursor=index=>{
    cursor.value=String(index);
    const point=timeline[index], candle=candleAt.get(point.time);
    updateBotRows(selected,point.time,candle.close);
    if (replayTimer!==null && renderedChartIdentity===reportData.identity && series) {
      chart?.setCrosshairPosition?.(candle.close,point.time,series);
    }
    for(const update of cursors) update(index);
    const trades=operations.filter(operation=>operation.time===point.time);
    e("backtest-reading").textContent=reportDate(point.time)+" · Clôture "+currency(candle.close)+
      " · Total "+currency(point.equity)+" · "+point.asset.toFixed(8)+" "+(scenarios.length>1?"BTC":symbol.replace(/USDT$/,""))+
      " · Réserve de renfort disponible "+currency(point.cash)+
      (point.spent==null?"":" · BTC acheté pour "+currency(point.spent)+" · Gains gardés en USDT "+currency(point.retained)+" · Achat BTC en attente "+currency(point.pending))+
      " · "+trades.length+" événement(s)";
  };
  const left=122,right=782,top=16,bottom=116;
  function plotX(index){return left+index*(right-left)/Math.max(1,timeline.length-1)}
  function plot(title,values,color,unit="USDT",secondary=null) {
    const figure=document.createElement("figure"), label=document.createElement("figcaption");
    const name=document.createElement("span"), reading=document.createElement("strong");
    name.textContent=title;
    label.append(name,reading);
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 800 150");
    svg.setAttribute("role","img");
    svg.setAttribute("aria-label",title+" et dates du backtest");
    const precision=unit==="USDT"?2:8;
    const min=Math.min(...values),max=Math.max(...values);
    const halfRange=Math.max(Math.abs(min)*0.02,10**(-precision));
    const low=max===min?Math.max(0,min-halfRange):min;
    const high=max===min?Math.max(max+halfRange,low+halfRange):max;
    const y=value=>bottom-(value-low)*(bottom-top)/(high-low);
    const plotRight=secondary?right-107:right;
    const xAt=index=>left+(plotX(index)-left)*(plotRight-left)/(right-left);
    function shape(tag,attributes) {
      const node=document.createElementNS(svg.namespaceURI,tag);
      for(const [key,value] of Object.entries(attributes)) node.setAttribute(key,value);
      svg.append(node);
      return node;
    }
    function axisText(x,ordinate,text,anchor) {
      const node=shape("text",{x,y:ordinate,"text-anchor":anchor,fill:"#b8c5d6","font-size":15});
      node.textContent=text;
    }
    const secondaryLow=secondary?Math.min(...secondary):0;
    const secondaryHigh=secondary?Math.max(Math.max(...secondary),secondaryLow+0.01):1;
    const secondaryY=value=>bottom-(value-secondaryLow)*(bottom-top)/(secondaryHigh-secondaryLow);
    for (const tick of [high,(low+high)/2,low]) {
      const ordinate=y(tick);
      shape("line",{x1:left,x2:plotRight,y1:ordinate,y2:ordinate,stroke:"#283443"});
      axisText(left-8,ordinate+4,fmt(tick,precision),"end");
      if (secondary) {
        const value=secondaryLow+(tick-low)/(high-low)*(secondaryHigh-secondaryLow);
        axisText(plotRight+8,ordinate+4,fmt(value,2),"start");
      }
    }
    const dateIndices=[...new Set([0,Math.floor((timeline.length-1)/2),timeline.length-1])];
    dateIndices.forEach((index,position)=>{
      const date=backtestDay.format(timeline[index].time*1000);
      axisText(xAt(index),140,date,position===0?"start":position===dateIndices.length-1?"end":"middle");
    });
    shape("polyline",{points:values.map((v,i)=>xAt(i)+","+y(v)).join(" "),fill:"none",stroke:color,"stroke-width":2});
    if (secondary) shape("polyline",{points:secondary.map((v,i)=>xAt(i)+","+secondaryY(v)).join(" "),
      fill:"none",stroke:"#ce9bf2","stroke-width":2,"stroke-dasharray":"5 3"});
    const line=shape("line",{y1:top,y2:bottom,stroke:"#a5b4c7","stroke-dasharray":"4 4"});
    const dot=shape("circle",{r:4.5,fill:color,stroke:"#111720","stroke-width":1.5});
    const secondDot=secondary?shape("circle",{r:4.5,fill:"#ce9bf2"}):null;
    cursors.push(index=>{
      const x=xAt(index);
      line.setAttribute("x1",x);
      line.setAttribute("x2",x);
      dot.setAttribute("cx",x);
      dot.setAttribute("cy",y(values[index]));
      reading.textContent=reportDate(timeline[index].time)+" · "+fmt(values[index],precision)+" "+unit;
      if (secondDot) {
        secondDot.setAttribute("cx",x);
        secondDot.setAttribute("cy",secondaryY(secondary[index]));
        reading.textContent+=" · "+currency(secondary[index]);
      }
    });
    function pointAt(event) {
      const rect=svg.getBoundingClientRect();
      if (!rect.width) return;
      const position=(event.clientX-rect.left)*800/rect.width;
      const index=Math.round((position-left)*(timeline.length-1)/(plotRight-left));
      setCursor(Math.min(timeline.length-1,Math.max(0,index)));
    }
    svg.addEventListener("pointermove",pointAt);
    svg.addEventListener("pointerdown",pointAt);
    figure.append(label,svg);
    plots.append(figure);
  }
  if(used!=null) plot("Renforts cumulés (USDT)",timeline.map(point=>point.topUps??first.cash-point.cash),"#e8bf74");
  if (last.assetValue!=null) {
    plot("BTC détenu · quantité à gauche, valeur en USDT à droite (pointillés)",
      timeline.map(point=>point.asset),"#e8bf74","BTC",timeline.map(point=>point.assetValue));
  } else {
    const asset=symbol.replace(/USDT$/,"");
    plot("Quantité de "+asset,timeline.map(point=>point.asset),"#e8bf74",asset);
  }
  plot("Réserve totale valorisée (USDT)",timeline.map(point=>point.equity),"#45dbb1");
  plot("Réserve de renfort disponible (USDT)",timeline.map(point=>point.cash),"#7e9efe");
  if (last.retained!=null) plot("Gains conservés en USDT",timeline.map(point=>point.retained),"#61bdcb");
  const rows=operations.map(operation=>{
    const row=document.createElement("tr"),cell=document.createElement("td"),jump=document.createElement("button");
    jump.type="button";
    jump.textContent=reportDate(operation.time);
    jump.onclick=()=>setCursor(timeIndex.get(operation.time));
    cell.append(jump);
    row.append(cell);
    for(const value of [({BUY:"Achat",SELL:"Vente",BTC:"Achat BTC",TOPUP:"Renfort",GRID:"Nouvelle grille"})[operation.side],
      operation.price==null?"—":currency(operation.price),operation.qty==null?"—":fmt(operation.qty,8),
      operation.amount!=null?currency(operation.amount):operation.price!=null&&operation.qty!=null?currency(operation.price*operation.qty):"—",
      operation.fee==null?"—":currency(operation.fee),operation.grid??"—"]) {
      const td=document.createElement("td");
      td.textContent=value;
      row.append(td);
    }
    return row;
  });
  function filterOperations() {
    const filter=e("operation-filter").value;
    const visible=rows.filter((_,index)=>filter==="all"||operations[index].side===filter);
    e("backtest-operations").replaceChildren(...visible);
    e("operation-empty").hidden=visible.length>0;
  }
  e("operation-filter").onchange=filterOperations;
  filterOperations();
  cursor.oninput=()=>{pauseBacktestReplay();setCursor(Number(cursor.value));};
  e("backtest-play").onclick=()=>{
    if(replayTimer!==null) { pauseBacktestReplay(); return; }
    let index=0;
    setCursor(index);
    e("backtest-play").textContent="Pause";
    replayTimer=setInterval(()=>{
      if (!backtestMode || e("backtest-report").hidden || index>=timeline.length-1) {
        pauseBacktestReplay();
        return;
      }
      setCursor(++index);
    },Math.max(30,12000/Math.max(1,timeline.length-1)));
  };
  setCursor(timeline.length-1);
}
function renderBotSummary(scenario,scenarios) {
  const {timeline,operations,launches,btcAdded}=scenario;
  const isFutures=Array.isArray(launches);
  for (const id of ["backtest-bot-kpis","backtest-compounding","backtest-bots-detail"]) e(id).hidden=!isFutures;
  if (!isFutures) return;
  const bots=[timeline[0].time,...launches].map((time,index)=>({number:index+1,time,buys:0,sells:0}));
  for (const operation of operations) {
    const bot=bots[operation.grid-1];
    if (!bot) continue;
    if (operation.side==="BUY") bot.buys++;
    if (operation.side==="SELL") bot.sells++;
  }
  e("backtest-bots-launched").textContent=String(bots.length);
  e("backtest-bots-executed").textContent=String(bots.filter(bot=>bot.buys+bot.sells>0).length);
  e("backtest-bots-compounded").textContent=String(launches.length);
  const baseline=scenarios.find(item=>item.name==="Avec renfort");
  const samePeriod=baseline && !baseline.breach && !scenario.breach &&
    baseline.timeline.at(-1).time===timeline.at(-1).time;
  const difference=samePeriod ? " · Écart face au scénario avec renfort seul : "+currency(scenario.pnl-baseline.pnl) :
    " · Comparaison finale indisponible après franchissement du seuil de liquidation.";
  e("backtest-compounding").textContent=!scenario.compoundEnabled ?
    "Autocapitalisation inactive dans ce scénario." :
    !btcAdded ? "Autocapitalisation activée · aucun achat BTC exécuté." :
    btcAdded.toFixed(8)+" BTC rachetés · "+launches.length+" bot(s) financé(s) par les gains"+difference;
}
function updateBotRows(scenario,time,markPrice) {
  if (!Array.isArray(scenario.launches)) return;
  const bots=[scenario.timeline[0].time,...scenario.launches].filter(opened=>opened<=time)
    .map((opened,index)=>({number:index+1,opened,buys:0,sells:0,quantity:0,cashFlow:0,realized:0,topUps:0}));
  for (const trade of scenario.operations) {
    if (trade.time>time) break;
    const bot=bots[trade.grid-1];
    if (!bot) continue;
    if (trade.side==="TOPUP") bot.topUps+=trade.amount;
    if (!["BUY","SELL"].includes(trade.side)) continue;
    const buy=trade.side==="BUY";
    if (buy) bot.buys++;
    else {
      bot.sells++;
      bot.realized+=trade.realizedNet;
    }
    const change=trade.qty*(buy?1:-1);
    bot.quantity+=change;
    bot.cashFlow-=change*trade.price+trade.fee;
  }
  e("backtest-replay-date").textContent=reportDate(time);
  e("backtest-bots-table").replaceChildren(...bots.map(bot=>{
    const row=document.createElement("tr");
    const status=scenario.breach!=null&&time>=scenario.breach?"Scénario arrêté · seuil de liquidation":
      bot.buys===0?"En attente":bot.quantity>1e-10?"Position ouverte":"En grille";
    for (const value of [
      "Bot "+bot.number+(bot.number>1?" · BTC réinvesti":""),reportDate(bot.opened),
      currency(bot.number===1?scenario.initialBudget:scenario.extraBudget),currency(bot.topUps),bot.buys,bot.sells,
      fmt(Math.max(0,bot.quantity),6),currency(bot.realized),
      currency(bot.cashFlow+bot.quantity*markPrice-bot.realized),
      currency(bot.cashFlow+bot.quantity*markPrice),status,
    ]) {
      const cell=document.createElement("td");
      cell.textContent=String(value);
      row.append(cell);
    }
    return row;
  }));
}
e("backtest-scenario").onchange=renderBacktestReport;

const dayMillis=86400000;
function setBacktestDates(preset) {
  const end=new Date(Math.floor(Date.now()/dayMillis)*dayMillis);
  const start=new Date(end);
  if (preset==="days") start.setUTCDate(start.getUTCDate()-15);
  else {
    start.setUTCDate(1);
    start.setUTCMonth(start.getUTCMonth()-(preset==="month"?1:12));
    const lastDay=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)).getUTCDate();
    start.setUTCDate(Math.min(end.getUTCDate(),lastDay));
  }
  e("period-start").value=start.toISOString().slice(0,10);
  e("period-end").value=new Date(end-dayMillis).toISOString().slice(0,10);
  refreshBacktestPeriod();
}
e("period-15").onclick=()=>setBacktestDates("days");
e("period-month").onclick=()=>setBacktestDates("month");
e("period-year").onclick=()=>setBacktestDates("year");
e("period-start").onchange=e("period-end").onchange=refreshBacktestPeriod;

function backtestPeriod() {
  const start=Date.parse(e("period-start").value), end=Date.parse(e("period-end").value)+dayMillis;
  const days=(end-start)/dayMillis;
  if (!(days>=1 && days<=366 && end<=Date.now())) {
    throw Error("Choisis jusqu’à 366 jours complets, avec une date de fin au plus tard hier.");
  }
  const interval=days<=15?"1h":days<=80?"4h":"1d";
  return {interval,start,end,step:{"1h":3600000,"4h":14400000,"1d":dayMillis}[interval]};
}

async function datedCandles(market,symbol,period) {
  const {interval,start,end,step}=period;
  const query=new URLSearchParams({market,symbol,interval,startTime:start,endTime:end});
  const data=await api("/api/candles?"+query);
  const candles=data.candles.filter(({time,close})=>time*1000>=start && time*1000<end && close>0);
  if (candles.length!==(end-start)/step || candles.some(({time},index)=>time*1000!==start+index*step)) {
    throw Error("Historique Aster incomplet pour cette période ("+symbol+"). Sélectionne des dates plus récentes.");
  }
  return candles;
}

e("run-spot-backtest").onclick=async()=>{
  const output=e("dated-spot-result"), button=e("run-spot-backtest");
  const config=draftConfig(), symbol=e("gridSymbol").value, identity=chartIdentity();
  const engine=window.PaperGrid;
  if (!engine.valid(config)) { output.textContent="Vérifie les paramètres de grille et le capital disponible par ordre."; return; }
  button.disabled=true;
  output.textContent="Chargement de l’historique Spot…";
  try {
    const period=backtestPeriod();
    const candles=await datedCandles("spot",symbol,period);
    if (identity!==chartIdentity()) { output.textContent="La période ou la paire a changé. Relance le backtest."; return; }
    const result=engine.replay(symbol,config,candles);
    showBacktestReport(symbol,candles,[{name:"Spot",...result}]);
    output.textContent=pairLabel(symbol)+" · "+candles.length+" bougies "+period.interval+" · "+currency(result.pnl)+
      " ("+fmt(result.pnl/config.capital*100)+" %) · "+result.orders+" ordres · Frais "+currency(result.fees);
  } catch(error) {
    output.textContent=error.message;
  } finally { button.disabled=false; }
};

let backtestMode=false;
function setWorkspaceMode(backtest) {
  pauseBacktestReplay();
  backtestMode=backtest;
  e("backtest-period").hidden=!backtest;
  e("backtest-report").hidden=!backtest||!reportData;
  if (backtest && !e("period-start").value) setBacktestDates("days");
  e("mode-trading").ariaPressed=String(!backtest);
  e("mode-trading").className=backtest?"secondary":"";
  e("mode-backtest").ariaPressed=String(backtest);
  e("mode-backtest").className=backtest?"":"secondary";
  for (const id of ["trading-journal","spot-trading-actions","stop","grid-msg","account-settings","account-settings-link"]) {
    e(id).hidden=backtest;
  }
  e("run-perpetual-backtest").hidden=!backtest;
  e("reinvest-panel").hidden=!backtest;
  e("perp-minimum-orders-field").hidden=!backtest;
  e("spot-backtest-controls").hidden=!backtest;
  e("spot-backtest-controls").open=backtest;
  e("perpetual-risk-result").textContent="";
  applyChartMarkers();
  void refreshChart();
}
e("mode-trading").onclick=()=>setWorkspaceMode(false);
e("mode-backtest").onclick=()=>setWorkspaceMode(true);
function updateGridPanel() {
  const futures=e("market").value==="futures";
  e("spot-grid-panel").hidden=futures;
  e("perpetual-backtest").hidden=!futures;
}
e("market").onchange=()=>{updateGridPanel();pendingAutoFill=null;e("follow-grid").checked=false;refreshSelection();drawGridLines();void loadSymbols()};
e("pair-search").oninput=renderChartPairs;
e("pair-order").onchange=renderChartPairs;
e("pair-favorite").onclick=()=>{
  const key=marketKey();
  if (favorites.has(key)) favorites.delete(key);
  else favorites.add(key);
  try { localStorage.setItem("aster-chart-favorites", JSON.stringify([...favorites])); } catch {}
  renderChartPairs();
};
e("symbol").onchange=()=>{renderChartPairs();pendingAutoFill=null;e("follow-grid").checked=false;refreshSelection();drawGridLines()};
e("interval").onchange=()=>{pendingAutoFill=null;refreshSelection()};
e("gridSymbol").onchange=()=>{
  pendingAutoFill=null;
  for(const key of priceKeys)e(key).value="";
  e("fit-grid").checked=false;
  e("follow-grid").checked=true;
  editDraft();
};
for (const key of configKeys) e(key).oninput=()=>{
  if(priceKeys.includes(key)&&e("fit-grid").checked){
    e("fit-grid").checked=false;
    if(chart)series.applyOptions({autoscaleInfoProvider:chartScale});
  }
  editDraft();
};
e("restore-grid").onclick=()=>{draftDirty=false;loadGridConfig(lastGrid);syncChartToGrid()};
function historicalGridCandidates(history, currentPrice) {
  const prices=history.map(candle=>candle.close);
  const low=Math.min(currentPrice,...prices), high=Math.max(currentPrice,...prices);
  const width=high-low;
  if (!(width>0)) return [];
  return [0.65,1,1.35].flatMap(scale=>[2,4,6,8,12,16,24,30].map(levels=>({
    lowerPrice:Math.max(low*0.1,currentPrice-(currentPrice-low)*scale-width*0.05),
    upperPrice:currentPrice+(high-currentPrice)*scale+width*0.05,
    levels,
  })));
}

function selectHistoricalGrid(history, currentPrice, evaluate) {
  if (history.length<40) return null;
  const split=Math.floor(history.length*0.7);
  const training=history.slice(0,split), validation=history.slice(split);
  const candidates=historicalGridCandidates(training,currentPrice).map(config=>({config,score:evaluate(config,training)}))
    .filter(candidate=>Number.isFinite(candidate.score))
    .sort((a,b)=>b.score-a.score);
  const best=candidates[0];
  if (!best) return null;
  const validationScore=evaluate(best.config,validation);
  return Number.isFinite(validationScore) ? {...best,validationScore} : null;
}

function optimizationSummary(best, capital) {
  return "Optimisation "+fmt(best.score/capital*100)+" % · Validation "+fmt(best.validationScore/capital*100)+" % après frais.";
}

function fillRecentRange() {
  const history=currentCandles.slice(0,-1).filter(candle=>candle.close>0);
  const config=draftConfig(), symbol=e("gridSymbol").value;
  const engine=window.PaperGrid;
  const output=e("spot-optimization");
  const best=selectHistoricalGrid(history,history.at(Math.floor(history.length*0.7)-1)?.close,(candidate,period)=>{
    const settings={...config,...candidate};
    const result=engine.replay(symbol,settings,period);
    return result?.orders>=3 ? result.pnl : -Infinity;
  });
  const price=history.at(-1)?.close;
  if (!(price>0)) { output.textContent="Historique Spot indisponible."; return; }
  const validated=best && price>=best.config.lowerPrice && price<=best.config.upperPrice;
  const settings=validated ? best.config : {lowerPrice:price*0.97,upperPrice:price*1.03};
  for(const [key,value] of Object.entries(settings)) e(key).value=String(value);
  editDraft();
  output.textContent=validated?optimizationSummary(best,config.capital):"Fourchette indicative ±3 %. Aucune grille validée après frais sur cet historique.";
}
e("fill-range").onclick=()=>{
  const spotKey="spot:"+e("gridSymbol").value+":"+e("interval").value;
  if (renderedChartKey===spotKey && chartKey()===spotKey) return fillRecentRange();
  pendingAutoFill=spotKey;
  draftDirty=true;
  e("follow-grid").checked=true;
  syncChartToGrid();
  void refreshChart();
};
e("fit-grid").onchange=()=>{
  if(chart)series.applyOptions({autoscaleInfoProvider:chartScale});
  drawGridLines();
};
e("follow-grid").onchange=()=>{const market=e("market").value;syncChartToGrid();if(market!==e("market").value)void loadSymbols()};

window.addEventListener("error",ev=>{const box=e("api-message");if(box)box.textContent="Erreur JavaScript : "+String(ev.message||"inconnue")});
window.addEventListener("unhandledrejection",ev=>{const box=e("api-message");if(box)box.textContent="Erreur de chargement : "+String(ev.reason?.message||ev.reason||"inconnue")});
function minimumPerpetualQuantity(price, filters) {
  const lot=filters?.find(filter=>filter.filterType==="LOT_SIZE");
  const notionalFilter=filters?.find(filter=>filter.filterType==="MIN_NOTIONAL");
  const minimum=Number(lot?.minQty), step=Number(lot?.stepSize);
  const notional=Number(notionalFilter?.notional ?? notionalFilter?.minNotional ?? 0);
  if (!(minimum>0 && step>0 && notional>=0)) {
    throw Error("Minimum d’ordre Aster indisponible pour cette paire.");
  }
  const increments=Math.max(0,Math.ceil((notional/price-minimum)/step-1e-10));
  return Number((minimum+increments*step).toPrecision(14));
}
async function comparePerpetualRisk(event) {
  event.preventDefault();
  const output=e("perpetual-risk-result");
  const initialMode=backtestMode;
  const key=chartIdentity(), interval=e("interval").value, symbol=e("symbol").value;
  const [capital,leverage,reserve,collateralPct,maintenancePct]=[
    "capital","leverage","reserve","collateral","maintenance",
  ].map(name=>e("perp-"+name).valueAsNumber);
  const fees=e("perp-fees").valueAsNumber/10000;
  const minimumOrders=backtestMode && e("perp-minimum-orders").checked;
  const optimize=!backtestMode || event.submitter?.id==="optimize-perpetual";
  if (!(fees>=0 && fees<=0.01)) {
    output.textContent="Vérifie les frais de trading dans les options avancées.";
    return;
  }
  const levels=e("perp-levels").valueAsNumber;
  const low=e("perp-low").valueAsNumber, high=e("perp-high").valueAsNumber;
  if (!optimize && (!Number.isNaN(low)||!Number.isNaN(high)) && !(low>0&&high>low)) {
    output.textContent="Saisis deux bornes positives, avec un prix haut supérieur au prix bas.";
    return;
  }
  const button=e("run-perpetual-backtest");
  const autoButton=e("optimize-perpetual");
  button.disabled=autoButton.disabled=true;
  output.textContent="Chargement des historiques Futures et BTC Spot…";
  try {
    const period=initialMode?backtestPeriod():null;
    const getCandles=async(market,pair)=>period?datedCandles(market,pair,period):
      (await api("/api/candles?market="+market+"&symbol="+encodeURIComponent(pair)+"&interval="+interval)).candles.slice(0,-1);
    const [contract,btc]=await Promise.all([getCandles("futures",symbol),getCandles("spot","BTCUSDT")]);
    if (initialMode!==backtestMode) return;
    if (key!==chartIdentity()) { output.textContent="La paire ou l’intervalle a changé. Relance le backtest."; return; }
    const btcByTime=new Map(btc.map(({time,close})=>[time,close]));
    const history=contract.map(({time,close,high,low})=>({time,close,high,low,btc:btcByTime.get(time)}))
      .filter(({close,btc})=>close>0&&btc>0);
    if (history.length<2) throw Error("Historique synchronisé insuffisant. Essaie une autre unité graphique.");
    let filters;
    if (minimumOrders) {
      filters=chartPairs.futures.find(pair=>pair.symbol===symbol)?.filters;
      if (!filters) filters=(await api("/api/symbols?market=futures")).all.find(pair=>pair.symbol===symbol)?.filters;
      if (initialMode!==backtestMode || key!==chartIdentity()) return;
      minimumPerpetualQuantity(history[0].close,filters);
    }
    const collateral=collateralPct/100;
    const floor=Number.isNaN(low)?history[0].close*0.97:low;
    const ceiling=Number.isNaN(high)?history[0].close*1.03:high;
    const reinvest=backtestMode && !optimize && e("reinvest-enabled").checked;
    const share=e("reinvest-share").valueAsNumber/100;
    const extraBudget=e("reinvest-budget").valueAsNumber;
    const botLimit=e("reinvest-max");
    const maxGrids=botLimit.value==="" ? Infinity : botLimit.valueAsNumber;
    const minimumPurchase=e("reinvest-min").valueAsNumber;
    function evaluate(limit, period=history, settings={lowerPrice:floor,upperPrice:ceiling,levels}, compound=false, record=false) {
      const first=period[0];
      const spacing=(settings.upperPrice-settings.lowerPrice)/settings.levels;
      const entries=Array.from({length:settings.levels},(_,index)=>settings.lowerPrice+index*spacing);
      const grids=[{budget:capital*collateral,lots:new Map(),entries,start:0,reserve:limit}];
      let used=0, minimum=Infinity, realized=0, cycles=0, paid=0, btcAdded=0, reinvested=0, closedNet=0;
      const launches=[],operations=[];
      let lastBotDay=backtestDay.format(first.time*1000);
      const timeline=[{time:first.time,topUps:0,equity:capital+limit,asset:capital/first.btc,assetValue:capital,cash:limit,retained:0,pending:0,spent:0}];
      for (let index=1;index<period.length;index++) {
        const point=period[index];
        const filledExits=new Map();
        let exposure=0, unrealized=0;
        for (const grid of grids) {
          for (const [level,lot] of grid.lots) {
            const exitPrice=grid.entries[level]+spacing;
            if (point.high>=exitPrice) {
              realized+=lot.quantity*(exitPrice-lot.price);
              paid+=lot.quantity*exitPrice*fees;
              cycles++;
              const cycleNet=lot.quantity*(exitPrice-lot.price-(exitPrice+lot.price)*fees);
              closedNet+=cycleNet;
              if (compound) grid.reserve+=Math.max(0,cycleNet)*(1-share);
              if(record) operations.push({time:point.time,side:"SELL",price:exitPrice,qty:lot.quantity,fee:lot.quantity*exitPrice*fees,realizedNet:cycleNet,grid:grids.indexOf(grid)+1});
              grid.lots.delete(level);
              if (!filledExits.has(grid)) filledExits.set(grid,new Set());
              filledExits.get(grid).add(level);
            } else {
              exposure+=lot.quantity*point.close;
              unrealized+=lot.quantity*(point.close-lot.price);
            }
          }
        }
        const reserveBalance=()=>grids.reduce((sum,grid)=>sum+grid.reserve,0);
        const btcCollateral=(capital/first.btc+btcAdded)*point.btc*collateral;
        let equity=btcCollateral+realized+unrealized-paid+limit-reinvested-reserveBalance();
        const maintenance=exposure*maintenancePct/100;
        const excess=equity-maintenance;
        minimum=Math.min(minimum,excess);
        const netCash=()=>Math.max(0,closedNet);
        const snapshot=()=>({
          time:point.time,topUps:used,asset:capital/first.btc+btcAdded,assetValue:(capital/first.btc+btcAdded)*point.btc,cash:reserveBalance(),
          equity:(capital/first.btc+btcAdded)*point.btc+realized+unrealized-paid-reinvested+limit,
          retained:compound?Math.max(0,reserveBalance()-limit+used):netCash(),
          pending:compound?Math.max(0,share*netCash()-reinvested):0,spent:reinvested,
        });
        if (exposure>0 && excess<=maintenance) {
          let needed=2*maintenance-excess;
          for (const [gridIndex,grid] of grids.entries()) {
            if (!grid.lots.size || needed<=0 || grid.reserve<=0) continue;
            const topUp=Math.min(needed,grid.reserve);
            grid.reserve-=topUp;
            needed-=topUp;
            used+=topUp;
            equity+=topUp;
            if(record) operations.push({time:point.time,side:"TOPUP",amount:topUp,grid:gridIndex+1});
          }
        }
        if (exposure>0 && equity<=maintenance) {
          if(record) timeline.push(snapshot());
          return {used,minimum,breach:point.time,marginAtBreach:{btcCollateral,equity,maintenance},cycles,net:realized+unrealized-paid,btcAdded,reinvested,launches,timeline,operations,fees:paid+reinvested*fees};
        }
        if (compound) {
          const spend=Math.floor(Math.min(share*netCash()-reinvested,equity-exposure/leverage-maintenance)*100)/100;
          if (spend>=minimumPurchase) {
            btcAdded+=spend*(1-fees)/point.btc;
            if(record) operations.push({time:point.time,side:"BTC",price:point.btc,qty:spend*(1-fees)/point.btc,amount:spend,fee:spend*fees});
            reinvested+=spend;
            equity-=spend*(1-(1-fees)*collateral);
          }
          const allocated=(grids.length-1)*extraBudget;
          const day=backtestDay.format(point.time*1000);
          if (day!==lastBotDay && grids.length<maxGrids && btcAdded*point.btc*collateral>=allocated+extraBudget &&
              equity-exposure/leverage-maintenance>=extraBudget && excess>maintenance) {
            const shift=point.close-(settings.lowerPrice+settings.upperPrice)/2;
            if (entries[0]+shift>0) {
              grids.push({budget:extraBudget,lots:new Map(),entries:entries.map(price=>price+shift),start:index,reserve:0});
              launches.push(point.time);
              lastBotDay=day;
              if(record) operations.push({time:point.time,side:"GRID",grid:grids.length});
            }
          }
        }
        if (exposure>0 && excess<=maintenance) {
          if(record) timeline.push(snapshot());
          continue;
        }
        for (const grid of grids) {
          if (grid.start>=index) continue;
          let committed=[...grid.lots.values()].reduce((sum,lot)=>sum+lot.price*lot.quantity,0);
          for (let level=grid.entries.length-1;level>=0;level--) {
            const entryPrice=grid.entries[level];
            if (grid.lots.has(level) || filledExits.get(grid)?.has(level) ||
                period[index-1].close<entryPrice || point.low>entryPrice) continue;
            const quantity=minimumOrders ? minimumPerpetualQuantity(entryPrice,filters) :
              grid.budget*leverage/settings.levels/entryPrice;
            const notional=quantity*entryPrice;
            const fee=notional*fees;
            if (minimumOrders && committed+notional>grid.budget*leverage+1e-9) continue;
            const markedNotional=quantity*point.close;
            const openPnl=markedNotional-notional;
            const marginRequired=(exposure+Math.max(notional,markedNotional))/leverage;
            if (marginRequired+fee>equity+Math.min(0,openPnl)) continue;
            grid.lots.set(level,{quantity,price:entryPrice});
            if(record) operations.push({time:point.time,side:"BUY",price:entryPrice,qty:quantity,fee,grid:grids.indexOf(grid)+1});
            committed+=notional;
            exposure+=markedNotional;
            unrealized+=openPnl;
            paid+=fee;
            equity+=openPnl-fee;
          }
        }
        if(record) timeline.push(snapshot());
      }
      const last=period.at(-1).close;
      const openPnl=grids.reduce((sum,grid)=>sum+[...grid.lots.values()].reduce(
        (pnl,lot)=>pnl+lot.quantity*(last-lot.price),0),0);
      return {used,minimum,breach:null,cycles,net:realized+openPnl-paid,btcAdded,reinvested,launches,timeline,operations,fees:paid+reinvested*fees};
    }
    if (optimize) {
      const best=selectHistoricalGrid(history,history.at(Math.floor(history.length*0.7)-1)?.close,(candidate,period)=>{
        const result=evaluate(reserve,period,candidate);
        return result.breach===null && result.cycles>0 ? result.net : -Infinity;
      });
      const price=history.at(-1).close;
      const validated=best && price>=best.config.lowerPrice && price<=best.config.upperPrice;
      const settings=validated?best.config:{lowerPrice:price*0.97,upperPrice:price*1.03,levels};
      e("perp-low").value=String(settings.lowerPrice);
      e("perp-high").value=String(settings.upperPrice);
      e("perp-levels").value=String(settings.levels);
      updatePerpetualGridPreview();
      output.textContent=validated?optimizationSummary(best,capital)+" Financement exclu.":
        "Fourchette indicative ±3 %. Aucune grille validée après frais sur cet historique.";
      return;
    }
    function describe(result) {
      const status=result.breach===null ? "seuil non franchi" :
        "seuil franchi le "+new Date(result.breach*1000).toLocaleString("fr-FR");
      return result.cycles+" cycles · PnL grille "+currency(result.net)+" · "+status+" · réserve mobilisée "+currency(result.used)+" · marge excédentaire minimale "+currency(result.minimum);
    }
    const without=evaluate(0,history,undefined,false,true);
    const withReserve=evaluate(reserve,history,undefined,false,true);
    const compound=reinvest?evaluate(reserve,history,undefined,true,true):null;
    const scenarios=[[without,"Sans renfort"],[withReserve,"Avec renfort"],...(compound?[[compound,"Réinvestissement BTC"]]:[])];
    showBacktestReport(symbol,history,scenarios.map(([result,name])=>({
      name,...result,initialBudget:capital*collateral,extraBudget,compoundEnabled:result===compound,pnl:result.timeline.at(-1).equity-result.timeline[0].equity,
    })));
    const reinvestment=compound ? " Réinvestissement : "+describe(compound)+" · "+compound.btcAdded.toFixed(8)+
      " BTC achetés ("+currency(compound.reinvested)+") · "+(1+compound.launches.length)+" grilles simulées."+
      compound.launches.map((time,index)=>" Grille "+(index+2)+" : "+backtestDay.format(time*1000)+".").join("") : "";
    output.textContent=pairLabel(symbol)+" · "+history.length+" clôtures "+(period?.interval||interval)+
      ". Sans renfort : "+describe(without)+". Avec renfort : "+describe(withReserve)+reinvestment+
      (minimumOrders?". Taille minimale selon les filtres actuels Aster.":"")+
      ". Ordres simulés aux niveaux touchés par les mèches. Ventes des positions existantes traitées avant les achats. Aucun aller-retour sur un même niveau dans une bougie. Marge évaluée aux clôtures. Funding exclu.";
  } catch(error) {
    output.textContent=error.message;
  } finally {
    button.disabled=autoButton.disabled=false;
  }
}

function updateReinvestSplit() {
  const share=e("reinvest-share").valueAsNumber;
  const min=e("reinvest-min").valueAsNumber;
  e("reinvest-split").textContent=share>=0&&share<=100&&min>0 ?
    fmt(share,0)+" % vers le BTC · "+fmt(100-share,0)+" % conservés en USDT · Achat à partir de "+currency(min) : "";
}
e("reinvest-share").oninput=updateReinvestSplit;
e("reinvest-min").oninput=updateReinvestSplit;
updateReinvestSplit();
e("perpetual-risk-form").onsubmit=comparePerpetualRisk;
function updatePerpetualGridPreview() {
  drawGridLines();
  const low=e("perp-low").valueAsNumber, high=e("perp-high").valueAsNumber;
  const levels=e("perp-levels").valueAsNumber;
  const fee=e("perp-fees").valueAsNumber/10000;
  const output=e("perp-grid-yield");
  output.textContent="";
  if (!(low>0 && high>low && e("perp-levels").validity.valid && e("perp-fees").validity.valid)) return;
  const step=(high-low)/levels;
  const net=entry=>100*(step/entry-fee*(2+step/entry));
  output.textContent="Gain net par cycle sur le montant de l’ordre : "+
    fmt(net(high-step),4)+" % à "+fmt(net(low),4)+" % · frais aller-retour inclus.";
}
for (const id of ["perp-low","perp-high","perp-levels","perp-fees"]) e(id).oninput=updatePerpetualGridPreview;
e("backtest-window").onchange=renderPreview;
updateGridPanel();
void refreshState();
void refreshMarket();
void refreshChart();
void loadSymbols();if(e("market").value!=="spot")void loadSymbols("spot");setInterval(()=>{if(!document.hidden){refreshState();refreshMarket()}},10000);setInterval(()=>{if(!document.hidden)refreshChart()},30000);
})();
