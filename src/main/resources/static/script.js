/* Currency dashboard extension: preserves existing Spring Boot API contracts and rule-based advisor. */
const el = id => document.getElementById(id);
const formatRate = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-US',{maximumSignificantDigits:8}) : '—';
const pctText = value => Number.isFinite(value) ? (value>0?'+':'')+value.toFixed(2)+'%' : '—';
const trendFor = change => !Number.isFinite(change) ? 'unavailable' : change > 0.1 ? 'increasing' : change < -0.1 ? 'decreasing' : 'relatively stable';
let history = null, chart = null, forecastResult = null, forecastByDays = {}, ratesRequest = null, forecastRequest = null, dataVersion = 0, range = 'all';

async function request(path, signal) {
  const response = await fetch(path,{signal});
  let data;
  try { data = await response.json(); } catch {throw new Error('Server returned an unreadable response.');}
  if(!response.ok) throw new Error(data.message || 'Request failed. Please try again.');
  return data;
}

async function loadCurrencyOptions() {
  const currencies = await request('/api/currencies').catch(()=>[]);
  if(!Array.isArray(currencies) || !currencies.length){el('currencyStatus').textContent='Currency list unavailable. Default currencies can still be selected.';return;}
  for(const id of ['base','quote']) {
    const control=el(id), selected=control.value;
    control.replaceChildren(...currencies.map(({code,name})=>new Option(code+' — '+name,code)));
    if([...control.options].some(opt=>opt.value===selected)) control.value=selected;
  }
  el('currencyStatus').textContent=currencies.length+' currencies available.';
}
function selectedRates(){
  if(!history) return [];
  const n=range==='all'?history.rates.length:Number(range);
  return history.rates.slice(-n);
}
function percent(a,b){return Number.isFinite(a)&&Number.isFinite(b)&&b!==0 ? 100*(a-b)/b : NaN;}
function latestMetrics(){
  if(!history?.rates?.length)return null;
  const all=history.rates, rows=selectedRates(), latest=all.at(-1), previous=all.at(-2);
  const values=rows.map(r=>Number(r.rate)).filter(Number.isFinite);
  const average=values.reduce((a,b)=>a+b,0)/values.length;
  return {latest,previous,average,high:Math.max(...values),low:Math.min(...values),change:previous?percent(latest.rate,previous.rate):NaN,selectedCount:values.length};
}
function updateDashboard(){
  const m=latestMetrics();
  if(!m)return;
  const base=history.base,quote=history.quote;
  el('pairBadge').textContent=base+' / '+quote;
  el('asOfBadge').textContent='As of '+m.latest.date;
  el('latestRate').textContent=formatRate(m.latest.rate)+' '+quote;
  el('latestDate').textContent='1 '+base+' · '+m.latest.date;
  el('previousChange').textContent=pctText(m.change);
  el('previousChange').className= m.change>0?'up':m.change<0?'down':'';
  el('changeDirection').textContent='vs previous published observation';
  el('highLow').textContent=formatRate(m.high)+' / '+formatRate(m.low);
  el('rangeSummary').textContent='Highest / lowest · '+m.selectedCount+' observations';
  el('periodAverage').textContent=formatRate(m.average);
  el('averageSummary').textContent='Average of '+m.selectedCount+' observations';
  el('observationsCount').textContent=history.rates.length;
  el('latestObservationDate').textContent=m.latest.date;
  el('historySummary').textContent=m.selectedCount+' displayed of '+history.rates.length+' published observations · through '+m.latest.date;
  const movement=percent(m.latest.rate,m.average);
  const direction=trendFor(movement);
  const badge=el('trendBadge');badge.className='trend-badge '+(direction==='increasing'?'up':direction==='decreasing'?'down':'neutral');
  badge.textContent=direction==='unavailable'?'Trend unavailable':direction[0].toUpperCase()+direction.slice(1)+' vs average';
  el('trendDescription').textContent='Latest '+base+'/'+quote+' reference rate is '+(movement>0?'above':movement<0?'below':'equal to')+' the selected-period average ('+formatRate(m.average)+'). This is a historical observation, not a trading signal.';
}
function drawChart(predictions=[]) {
  if(!history)return;
  if(typeof Chart==='undefined'){
    el('chartContainer').hidden=true; el('chartStatus').hidden=false;
    el('chartStatus').textContent='Chart.js did not load. Historical rates and prediction tables remain available.';return;
  }
  const points=selectedRates(), observed=points.map(row=>({x:Date.parse(row.date),y:row.rate})), forecast=predictions.map(row=>({x:Date.parse(row.date),y:row.rate}));
  if(chart)chart.destroy();
  chart=new Chart(el('rateChart'),{
    type:'line',data:{datasets:[
      {label:'Historical reference rate',data:observed,borderColor:'#49ddb0',backgroundColor:'rgba(73,221,176,.06)',pointRadius:0,borderWidth:2.5,tension:.12,fill:true},
      {label:'Experimental prediction',data:forecast.length?[observed.at(-1),...forecast]:[],borderColor:'#aabdff',borderDash:[7,5],pointRadius:2,borderWidth:2,tension:0}
    ]},options:{responsive:true,maintainAspectRatio:false,parsing:false,interaction:{mode:'nearest',intersect:false},plugins:{legend:{labels:{color:'#d8e6f8'}},tooltip:{callbacks:{title:items=>new Date(items[0].parsed.x).toISOString().slice(0,10),label:item=>item.dataset.label+': '+formatRate(item.parsed.y)}}},scales:{x:{type:'linear',ticks:{color:'#9aafc9',maxTicksLimit:8,callback:value=>new Date(value).toISOString().slice(0,10)},grid:{color:'rgba(100,129,159,.08)'}},y:{title:{display:true,text:history.quote+' per '+history.base,color:'#9aafc9'},ticks:{color:'#9aafc9'},grid:{color:'rgba(100,129,159,.16)'}}}}
  });
}
function clearForecast(){
  forecastResult=null;forecastByDays={};el('results').hidden=true;
  el('forecastNarrative').textContent='Predictions and comparison with the historical baseline will appear here.';
  for(const n of [3,5,10]){el('forecast'+n).textContent='—';el('forecast'+n+'Change').textContent='Generate to view';el('forecast'+n+'Change').className='';}
}
async function loadRates(event){
  event?.preventDefault();
  ratesRequest?.abort();forecastRequest?.abort();dataVersion++;
  const version=dataVersion,base=el('base').value.toUpperCase(),quote=el('quote').value.toUpperCase();
  if(base===quote){el('status').textContent='Choose different base and target currencies.';return;}
  history=null;clearForecast();el('predict').disabled=true;el('loadButton').disabled=true;
  el('status').textContent='Loading '+base+' → '+quote+' historical reference rates…';
  const controller=new AbortController();ratesRequest=controller;
  try{
    const data=await request('/api/rates/'+encodeURIComponent(base)+'/'+encodeURIComponent(quote),controller.signal);
    if(controller.signal.aborted||version!==dataVersion)return;
    if(!Array.isArray(data.rates)||!data.rates.length)throw new Error('No historical exchange rates were returned.');
    history=data;el('status').textContent='Loaded '+base+' → '+quote+'.';el('forecastStatus').textContent='Choose a forecast period to begin.';
    el('predict').disabled=false;updateDashboard();drawChart();
  }catch(err){if(!controller.signal.aborted)el('status').textContent=err.message;}
  finally{if(version===dataVersion)el('loadButton').disabled=false;}
}
function renderForecastCards(){
  if(!history)return;
  const last=Number(history.rates.at(-1).rate);
  for(const n of [3,5,10]){
    const lastPrediction=forecastByDays[n]?.predictions?.at(-1);
    el('forecast'+n).textContent=lastPrediction?formatRate(lastPrediction.rate):'—';
    const v=lastPrediction?percent(Number(lastPrediction.rate),last):NaN;
    el('forecast'+n+'Change').textContent=Number.isFinite(v)?pctText(v)+' vs last rate':'Unavailable';
    el('forecast'+n+'Change').className=v>0?'up':v<0?'down':'';
  }
}
function renderForecast(result,days){
  const predictions=Array.isArray(result.predictions)?result.predictions:[];
  const last=Number(history.rates.at(-1).rate),lastForecast=predictions.at(-1);
  el('rateColumn').textContent=history.quote+' per '+history.base;
  el('predictions').replaceChildren(...predictions.map(({date,rate})=>{
    const row=document.createElement('tr');
    row.insertCell().textContent=date;
    row.insertCell().textContent=formatRate(rate);
    row.insertCell().textContent=pctText(percent(Number(rate),last));
    return row;
  }));
  const bt=result.backtest;
  if(bt){
    el('backtestSummary').textContent=bt.windows+' historical evaluation windows over '+days+' calendar days · '+bt.observations+' published rate observations scored.';
    el('modelError').textContent=formatRate(bt.modelMAE);el('baselineError').textContent=formatRate(bt.baselineMAE);el('modelWins').textContent=bt.modelWins+' / '+bt.windows;
    el('backtestMetrics').hidden=bt.windows===0;
  }else{el('backtestSummary').textContent='Backtest unavailable.';el('backtestMetrics').hidden=true;}
  const trend=lastForecast?trendFor(percent(Number(lastForecast.rate),last)):'unavailable';
  el('forecastNarrative').textContent=lastForecast?'The '+days+'-day experimental forecast for '+history.base+'/'+history.quote+' is '+formatRate(lastForecast.rate)+' on '+lastForecast.date+' ('+pctText(percent(Number(lastForecast.rate),last))+' from the latest published rate). The projected trend is '+trend+'.':'Forecast data unavailable.';
  el('results').hidden=false;drawChart(predictions);
}
async function loadForecast(event){
  event?.preventDefault();if(!history){el('forecastStatus').textContent='Load a currency pair first.';return;}
  forecastRequest?.abort();const controller=new AbortController();forecastRequest=controller;
  const version=dataVersion,days=Number(el('days').value),pair=history.base+'/'+history.quote;
  el('predict').disabled=true;el('forecastStatus').textContent='Calculating 3-, 5-, and 10-day forecasts…';
  try{
    const horizons=[3,5,10];
    const results=await Promise.all(horizons.map(n=>request('/api/forecast/'+pair+'?days='+n,controller.signal).then(data=>({n,data})).catch(error=>({n,error}))));
    if(controller.signal.aborted||version!==dataVersion)return;
    forecastByDays={};for(const r of results)if(r.data)forecastByDays[r.n]=r.data;
    forecastResult=forecastByDays[days]||null;
    if(!forecastResult)throw new Error(results.find(r=>r.n===days)?.error?.message||'Forecast is unavailable.');
    renderForecastCards();renderForecast(forecastResult,days);
    el('forecastStatus').textContent='Forecast updated for '+pair+'.';
  }catch(err){if(!controller.signal.aborted)el('forecastStatus').textContent='Forecast unavailable: '+err.message;}
  finally{if(!controller.signal.aborted&&version===dataVersion)el('predict').disabled=false;}
}
function snapshot(){
  if(!history)return null;
  const m=latestMetrics(),base=history.base,quote=history.quote;
  const predicted=forecastResult?.predictions?.at(-1),rate=Number(m.latest.rate),p=predicted?Number(predicted.rate):NaN;
  return {m,base,quote,rate,p,predicted,horizon:Number(el('days').value),forecastPct:percent(p,rate),forecastTrend:trendFor(percent(p,rate)),backtest:forecastResult?.backtest};
}
// Adapted from the original professor-provided advisorReply(question) keyword/regex architecture.
function advisorReply(question){
  const text=question.toLowerCase().trim();
  const caution='Educational estimates only; not personalized financial advice or guaranteed outcomes.';
  if(/^(hi|hello|help|hey)\b/.test(text))return 'Ask about exchange, convert, hold, risks, moving averages, the current rate, forecast, or model accuracy. '+caution;
  const s=snapshot();
  if(!s)return 'Please select two currencies and click Load rates first. '+caution;
  const {m,base,quote,rate,forecastPct,forecastTrend,backtest}=s;
  const intro=base+'/'+quote+' · Latest published rate: 1 '+base+' = '+formatRate(rate)+' '+quote+' (as of '+m.latest.date+'). Previous observation change: '+pctText(m.change)+'.';
  const average='The selected-period moving average is '+formatRate(m.average)+' '+quote+' per '+base+'. The latest rate is '+(rate>m.average?'above':rate<m.average?'below':'equal to')+' that average.';
  if(/risk|danger|volatil|inflation|interest|safe/.test(text))return intro+'\nRISKS: Currency values change due to inflation, interest rates, central bank decisions, economic announcements, political events and conversion fees. Historical linear trends cannot anticipate sudden events. '+caution;
  if(/accur|backtest|mae|performance|reliable|baseline|error/.test(text))return backtest? 'For '+base+'/'+quote+', the linear-regression backtest MAE is '+formatRate(backtest.modelMAE)+' versus '+formatRate(backtest.baselineMAE)+' for the hold-last-rate baseline. The model won '+backtest.modelWins+' of '+backtest.windows+' historical windows. Lower MAE means a smaller average error. '+caution:'Generate a forecast first to see backtest accuracy. '+caution;
  if(/average|sma|moving/.test(text))return intro+'\n'+average+' The averaging period follows the selected historical chart range. '+caution;
  if(/forecast|predict|next|future|trend|up|down|increas|decreas/.test(text)){
    let matched=/\b(three|3|five|5|ten|10)\b/.exec(text);
    let n=matched?({'three':3,'3':3,'five':5,'5':5,'ten':10,'10':10}[matched[1]]):s.horizon;
    const outcome=forecastByDays[n]?.predictions?.at(-1);
    if(!outcome)return 'Please click Generate forecast to calculate '+n+'-day predictions for '+base+'/'+quote+'. '+caution;
    const delta=percent(Number(outcome.rate),rate);
    return intro+'\n'+n+'-day projection: '+formatRate(outcome.rate)+' '+quote+' per '+base+' on '+outcome.date+' ('+pctText(delta)+' vs latest). The estimated trend is '+trendFor(delta)+'. '+caution;
  }
  if(/buy|should (?:i |we )?exchange|exchange (?:now|this)|purchase|swap/.test(text))return intro+'\n'+average+'\nEXCHANGE CHECKLIST: Compare quoted rates and conversion fees, consider inflation and interest rates, review recent volatility, and check your actual payment timing. '+caution;
  if(/sell|convert|conversion|transfer/.test(text))return intro+'\nCONVERSION CHECKLIST: Review the direction of the currency pair, spreads, transfer fees, settlement timing and whether the quoted direction matches your intended transaction. '+caution;
  if(/hold|wait|keep/.test(text))return intro+'\nHistorical movement vs the selected-period average is '+trendFor(percent(rate,m.average))+'. '+(s.predicted?'The model projects a '+s.forecastTrend+' trend over '+s.horizon+' calendar days.':'Generate a forecast to see a predicted trend.')+' Trends alone cannot determine when to exchange. '+caution;
  if(/latest|current|rate|date|source|data/.test(text))return intro+'\nData source: Frankfurter published reference exchange rates, not real-time quotes. '+caution;
  return 'I can explain the current '+base+'/'+quote+' rate, exchange or conversion considerations, holding, risks, moving averages, predictions, and model accuracy. Try one of the suggested questions. '+caution;
}
function addChat(message,who){const div=document.createElement('div');div.className='chatmsg '+who;div.textContent=message;el('chatMessages').append(div);el('chatMessages').scrollTop=el('chatMessages').scrollHeight;}
function askBot(question){if(!question.trim())return;addChat(question.trim(),'user');addChat(advisorReply(question),'bot');}
function initialize(){
  el('pairForm').addEventListener('submit',loadRates);
  el('forecastForm').addEventListener('submit',loadForecast);
  el('swap').addEventListener('click',()=>{const b=el('base'),q=el('quote');[b.value,q.value]=[q.value,b.value];el('pairForm').requestSubmit();});
  document.querySelectorAll('[data-count]').forEach(button=>button.addEventListener('click',()=>{range=button.dataset.count;document.querySelectorAll('[data-count]').forEach(b=>b.classList.toggle('active',b===button));if(history){updateDashboard();drawChart(forecastResult?.predictions||[]);}}));
  el('advisorForm').addEventListener('submit',event=>{event.preventDefault();const input=el('advisorQuestion'),question=input.value.trim();if(!question)return;askBot(question);input.value='';});
  document.querySelectorAll('[data-prompt]').forEach(button=>button.addEventListener('click',()=>askBot(button.dataset.prompt)));
  loadCurrencyOptions();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initialize);else initialize();
