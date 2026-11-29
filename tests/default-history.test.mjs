import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
const code=html.slice(html.indexOf('async function restoreCloud(){'),html.indexOf('async function forgetCloud(){'));
function fixture(response){
  const state={source:{value:'public',onchange(){}},ownerSession:false,marketData:null,requests:[],CLOUD_KEY:'test',savedCloudToken:()=>'',localStorage:{removeItem(){}},AbortSignal,localDate:()=> '2026-11-29'};
  const fields={'#cloudToken':{},'#cloudStatus':{},'#lookback':{options:[{value:'auto'},{value:'120'}],value:'120'}};
  state.$=id=>fields[id];state.displayOwnerSession=active=>state.ownerSession=active;
  state.fetch=async(url,options)=>{state.requests.push([url,options.method||'GET']);return response};
  vm.createContext(state);vm.runInContext(code,state);
  return state;
}
test('authorized saved snapshot automatically selects Advanced History',async()=>{
  const snapshot={csv:'date,asset',cloud:true,issues:[],count:70,first:'2020-01-31',last:'2026-10-31',cutoff:'2026-11'};
  const s=fixture({ok:true,json:async()=>({data:snapshot})});assert.equal(await s.restoreCloud(),true);assert.equal(s.source.value,'market');assert.equal(s.marketData,snapshot);assert.deepEqual(s.requests,[['/api/private-market','GET']]);assert.equal(s.$('#lookback').value,'auto');
});
test('anonymous or empty-snapshot browsers keep public history',async()=>{
  for(const response of [{ok:false},{ok:true,json:async()=>({data:null})}]){const s=fixture(response);assert.equal(await s.restoreCloud(),false);assert.equal(s.source.value,'public');assert.equal(s.marketData,null);assert.deepEqual(s.requests,[['/api/private-market','GET']]);}
});
