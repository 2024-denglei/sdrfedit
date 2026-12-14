// Run against a development build. Angular debug APIs allow a deterministic
// wizard fixture without a live template service, model or external requests.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = resolve(process.env.SDRF_BUILD_DIR || '/tmp/sdrf-quality-dev/browser');
const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH, headless:true});
try {
  const page = await browser.newPage({viewport:{width:1280,height:900}});
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    const path=resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if (url.hostname!=='localhost' || !path.startsWith(root+sep)) return route.abort();
    const type={'.js':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json'}[extname(path)];
    if (!type) return route.fulfill({status:404});
    await route.fulfill({contentType:type,body:await readFile(path)});
  });
  await page.goto('http://localhost/');
  await page.getByRole('button',{name:/Create New SDRF/}).click();
  await page.locator('sdrf-wizard').waitFor({state:'attached'});
  await page.evaluate(async()=>{
    const app = window.ng.getComponent(document.querySelector('sdrf-wizard'));
    const w = app.wizardState;
    const name='characteristics[developmental stage]';
    const state=structuredClone(w.getState());
    state.sampleCount=2;
    state.samples=[1,2].map(index=>({index,sourceName:'S'+index,biologicalReplicate:1}));
    state.msRuns=[1,2].map(i=>({id:'r'+i,name:'Run '+i,channels:[{role:'sample',sampleIndex:i,label:'label free sample'}]}));
    state.dataFiles=[1,2].map(i=>({fileName:i+'.raw',runId:'r'+i}));
    state.factorDecision='none';
    state.noFactorReason='Inventory';
    state.templateSnapshotId='fixture';
    state.leafTemplateRefs=[{name:'fixture',version:'1.0.0'}];
    state.effectiveColumns=['source name',name,'assay name','comment[data file]','comment[label]'].map(name=>({name,requirement:'required'}));
    state.characteristicColumns=[state.effectiveColumns[1]];
    w.hydrate(state);
    w.isStep1Valid=()=>true;
    app.templateService.checkAttribute=async()=>({status:'valid'});
    app.templateService.validateTableReport=async()=>({valid:true,complete:false,pendingRules:['example'],issues:[]});
    await app.autoAnnotation.bridge.applyAction({op:'applyCharacteristicDraft',args:[name,[{value:'juvenile'},{value:'adult'}],'explicit',['juvenile','adult']],
      reasoning:'Example comparison',citations:[{source:'paper',title:'Fixture paper',snippet:'Source excerpt'}]});
    w.goToStep(4);
  });
  const review=page.locator('wizard-review-create');
  await review.getByText(/Some checks are still pending/).waitFor().catch(async err=>{console.log(errors, (await page.locator('body').innerText()).slice(-1350));throw err;});
  const create=page.locator('sdrf-wizard .btn-create');
  assert.ok(await create.isDisabled());
  await page.evaluate(()=>{
    const app = window.ng.getComponent(document.querySelector('sdrf-wizard'));
    app.templateService.validateTableReport=async()=>({valid:true,complete:true,pendingRules:[],issues:[]});
  });
  await review.getByText('Re-validate',{exact:true}).click();
  await review.getByText(/Ready to create SDRF/).waitFor();
  assert.ok(await create.isEnabled());
  const audit=review.locator('wizard-annotation-review');
  await audit.getByText(/Sample and file mappings ·/).click();
  await audit.getByRole('searchbox').fill('2.raw');
  await audit.getByText('1 matching rows').waitFor();
  assert.match(await audit.locator('details.review').first().locator('.change').innerText(), /S2/);
  await audit.getByText(/AI changes & evidence/).click();
  await audit.locator('select').selectOption('characteristics[developmental stage]');
  await audit.getByText('Lock AI edits',{exact:true}).click();
  await audit.locator('.entry summary').click();
  assert.match(await audit.innerText(),/Source excerpt/);
  const download=page.waitForEvent('download');
  await audit.getByText('Download review report').click();
  const report=JSON.parse(await readFile(await (await download).path(),'utf8'));
  assert.deepEqual(report.lockedFields,['characteristics[developmental stage]']);
  assert.equal(report.status,'ready');
  assert.ok(report.appliedAiChanges[0].changes.some(c=>c.after==='adult'));
  const tsvDownload=page.waitForEvent('download');
  const result=await page.evaluate(async()=>{
    const app=window.ng.getComponent(document.querySelector('sdrf-wizard'));
    const auto=app.autoAnnotation;
    await auto.start({request:async()=>{ throw new Error('No chat requests expected in review'); }});
    if (auto.status()==='complete') auto.download();
    return [auto.status(),auto.issues()];
  });
  assert.deepEqual(result,['complete',[]]);
  const [header,...rows]=(await readFile(await (await tsvDownload).path(),'utf8')).trimEnd().split('\n').map(line=>line.split('\t'));
  assert.deepEqual(rows.map(row=>row[header.indexOf('characteristics[developmental stage]')]),['juvenile','adult']);
  assert.deepEqual(rows.map(row=>row[header.indexOf('comment[data file]')]),['1.raw','2.raw']);
  const checks=await page.evaluate(async()=>{
    const app=window.ng.getComponent(document.querySelector('sdrf-wizard'));
    const auto=app.autoAnnotation;
    const signal=new AbortController().signal;
    const clean=await auto.validate(signal);
    const original=auto.exporter.exportToTsv.bind(auto.exporter);
    auto.exporter.exportToTsv=table=>original(table).replace('adult','juvenile');
    const failed=await auto.validate(signal);
    auto.exporter.exportToTsv=original;
    return [clean.issues,failed.issues];
  });
  assert.deepEqual(checks[0],[]);
  assert.match(checks[1].join(' '),/expected .*adult/);
  assert.deepEqual(errors,[]);
  console.log('PASS review readiness, mapping search, AI evidence, lock, JSON and TSV downloads, tampered export rejection');
} finally {
  await browser.close();
}
