(function(root){
'use strict';
const HOLDINGS='riskpath.holdings.v1',TARGET='riskpath.target.v1';
function ticker(v){const s=String(v??'').trim().toUpperCase();if(!/^[A-Z0-9][A-Z0-9._-]{0,15}$/.test(s))throw Error('Enter a ticker (letters, numbers, dot, dash or underscore).');return s}
function amount(v){if(v===''||v===null||typeof v==='boolean'||!Number.isFinite(Number(v))||Number(v)<0||Number(v)>1e12)throw Error('Enter a nonnegative USD market value up to $1 trillion.');return Math.round(Number(v)*100)/100}
function isoDate(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))throw Error('Choose a valid valuation date.');const d=new Date(v+'T00:00:00Z');if(!Number.isFinite(d.valueOf())||d.toISOString().slice(0,10)!==v)throw Error('Choose a valid valuation date.');return v}
function normalize(rows){
 if(!Array.isArray(rows)||rows.length>200)throw Error('Use up to 200 holdings.');
 const out=new Map();
 for(const row of rows){const t=ticker(row.ticker),v=amount(row.value);out.set(t,(out.get(t)||0)+v);if(out.get(t)>1e12)throw Error('Combined position exceeds $1 trillion.')}
 return [...out].map(([ticker,value])=>({ticker,value:Math.round(value*100)/100})).filter(r=>r.value>0).sort((a,b)=>a.ticker.localeCompare(b.ticker))
}
function validateTarget(t){
 if(!t||t.version!==1||!(['public','market','csv','synthetic'].includes(t.source)||/^riskpath-(v3|core|diversified|parity|classic)$/.test(String(t.source)))||!Array.isArray(t.assets)||!Array.isArray(t.weights)||!t.assets.length||t.assets.length!==t.weights.length||t.assets.length>200)return null;
 try{
  const assets=t.assets.map(ticker),weights=t.weights.map(Number);
  if(new Set(assets).size!==assets.length||weights.some(w=>!Number.isFinite(w)||w<0||w>1)||Math.abs(weights.reduce((a,b)=>a+b,0)-1)>1e-6)return null;
  isoDate(t.dataAsOf);
  const saved=new Date(t.savedAt);if(!Number.isFinite(saved.valueOf()))return null;
  return {...t,assets,weights};
 }catch(e){return null}
}
function compare(rows,target){
 const holdings=normalize(rows),total=holdings.reduce((s,r)=>s+r.value,0);
 const model=validateTarget(target),values=new Map(holdings.map(r=>[r.ticker,r.value]));
 const weights=new Map(model?model.assets.map((t,i)=>[t,model.weights[i]]):[]);
 const keys=new Set([...values.keys(),...Array.from(weights.keys()).filter(t=>weights.get(t)>1e-8)]);
 const items=[...keys].map(t=>{const value=values.get(t)||0,current=total?value/total:null,covered=weights.has(t),targetWeight=model&&covered?weights.get(t):null;
 return {ticker:t,value,current,target:targetWeight,delta:targetWeight!==null&&current!==null?current-targetWeight:null,gap:targetWeight!==null&&total>0?total*targetWeight-value:null,covered}});
 const unmatched=model?holdings.filter(r=>!weights.has(r.ticker)).reduce((s,r)=>s+r.value,0):0;
 items.sort((a,b)=>Math.max(b.current||0,b.target||0)-Math.max(a.current||0,a.target||0)||a.ticker.localeCompare(b.ticker));
 // Never silently treat unsupported positions as sale candidates or equivalent TSP/ETF proxies.
 const comparable=!!(model&&total>0&&unmatched===0&&model.source!=='synthetic');
 const turnover=comparable?items.reduce((s,r)=>s+Math.abs(r.delta||0),0)/2:null;
 return {total,items,unmatched,comparable,turnover,target:model}
}
function read(storage,key){try{return JSON.parse(storage.getItem(key)||'null')}catch(e){return null}}
function load(storage){const h=read(storage,HOLDINGS);try{return {date:isoDate(h.date),rows:normalize(h.rows)}}catch(e){return null}}
function save(storage,date,rows){const data={version:1,date:isoDate(date),rows:normalize(rows)};storage.setItem(HOLDINGS,JSON.stringify(data));return data}
const api={HOLDINGS,TARGET,ticker,amount,isoDate,normalize,validateTarget,compare,load,save,read};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.RiskPathHoldings=api;
})(typeof globalThis!=='undefined'?globalThis:this);
