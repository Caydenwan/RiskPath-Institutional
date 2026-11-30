// Synchronize browser Python sources with the tested native modules.
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=new URL('../',import.meta.url);
const path=new URL('web/worker.js',root);
const old=readFileSync(path,'utf8');
const begin=old.indexOf('for(const [name,src] of Object.entries(');
const end=old.indexOf('await p.runPythonAsync(');
if(begin<0||end<begin)throw Error('Worker layout unexpected');
const modules=['engine','institutional','crisis','forecast','public_research','research','personal','estimation','goal_planner','factor_analytics'];
const sources=Object.fromEntries(modules.map(n=>[n+'.py',readFileSync(new URL('riskpath_quant/'+n+'.py',root),'utf8')]));
let suffix=old.slice(end).replace('from research import diagnostics\\n','from research import diagnostics, allocation_diagnostics\\n').replace('diagnostics(r,p,last))','diagnostics(r,p,last,covariance_override=s))').replace('benchmark=(1+ref.net).cumprod().tolist(),sleeves=','benchmark=(1+ref.net).cumprod().tolist(),allocation_quality=allocation_diagnostics(r,p,last,covariance_override=s),sleeves=');
const output=old.slice(0,begin)+'for(const [name,src] of Object.entries('+JSON.stringify(sources)+"))p.FS.writeFile('/home/pyodide/'+name,src);"+suffix;
writeFileSync(fileURLToPath(path),output,'utf8');
