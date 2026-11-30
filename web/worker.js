// Runs the Plan page's Python engine in the browser with Pyodide.
// The engine files in ./py/ are copies of riskpath_quant/*.py made by site_data.py.
'use strict';
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/';
let ready = null;

async function boot() {
  importScripts(PYODIDE + 'pyodide.js');
  const py = await loadPyodide({indexURL: PYODIDE});
  await py.loadPackage(['numpy', 'scipy', 'pandas']);
  const files = await (await fetch('./py/manifest.json')).json();
  for (const name of files) py.FS.writeFile('/home/pyodide/' + name, await (await fetch('./py/' + name)).text());
  py.FS.writeFile('/home/pyodide/returns.csv', await (await fetch('./public-long-history-returns.csv')).text());
  py.FS.writeFile('/home/pyodide/phases.csv', await (await fetch('./public-economic-phases.csv')).text());
  await py.runPythonAsync([
    'import json, pandas as pd',
    'from web_api import plan',
    "R = pd.read_csv('returns.csv', index_col=0, parse_dates=True)",
    "P = pd.read_csv('phases.csv', index_col=0, parse_dates=True)",
  ].join('\n'));
  return py;
}

self.onmessage = async event => {
  try {
    if (!ready) {
      postMessage({status: 'loading', message: 'Loading the Python engine (first time takes 20 to 40 seconds)…'});
      ready = boot();
    }
    const py = await ready;
    postMessage({status: 'loading', message: 'Calculating…'});
    py.globals.set('payload', JSON.stringify(event.data.inputs));
    const out = await py.runPythonAsync('json.dumps(plan(R, json.loads(payload), P), allow_nan=False)');
    postMessage({status: 'done', result: JSON.parse(out)});
  } catch (err) {
    ready = null;
    postMessage({status: 'error', message: String(err.message || err).slice(-600)});
  }
};
