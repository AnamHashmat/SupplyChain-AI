let forecastChart;
const $ = id => document.getElementById(id);
async function api(path, options={}) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.detail || "Request failed");
  return data;
}
function notice(message, error=false){const n=$("notice");n.textContent=message;n.hidden=false;n.classList.toggle("error",error);window.scrollTo({top:0,behavior:"smooth"});}
function statusClass(s){return s.toLowerCase().replaceAll(" ","-");}
async function loadDashboard(){
  try{
    const [s, inv, delivery, forecasts] = await Promise.all([
      api("/api/summary"),api("/api/inventory"),api("/api/delivery-risk"),api("/api/forecast?horizon=7")
    ]);
    $("products").textContent=s.products;$("units").textContent=s.units_sold_30d.toLocaleString();
    $("shortages").textContent=s.shortage_risks;$("overstocks").textContent=s.overstock_risks;
    $("inventoryTable").innerHTML=inv.map(x=>`<tr><td><b>${x.product_name}</b></td><td>${Number(x.current_stock).toLocaleString()}</td><td>${Number(x.avg_daily_demand).toFixed(1)}</td><td>${Number(x.days_of_stock).toFixed(1)} days</td><td>${x.suggested_reorder.toLocaleString()} units</td><td><span class="status ${statusClass(x.status)}">${x.status}</span></td></tr>`).join("");
    $("deliveryTable").innerHTML=delivery.map(x=>`<tr><td>${x.order_id}</td><td><b>${x.supplier}</b></td><td>${x.distance_km}</td><td>${x.supplier_reliability}</td><td>${(x.delay_probability*100).toFixed(1)}%</td><td><span class="status ${x.risk.toLowerCase()}">${x.risk}</span></td></tr>`).join("");
    renderForecast(forecasts.results);
  }catch(e){notice(e.message,true);}
}
function renderForecast(results){
  const labels=results[0]?.forecast.map(x=>x.date.slice(5))||[];
  const colors=["#3675e8","#8a63d2","#20a47a","#e1a13c","#dc6c68"];
  const datasets=results.map((p,i)=>({label:p.product_name,data:p.forecast.map(x=>x.predicted_units),borderColor:colors[i%colors.length],backgroundColor:colors[i%colors.length],borderWidth:2,tension:.35,pointRadius:2}));
  if(forecastChart)forecastChart.destroy();
  forecastChart=new Chart($("forecastChart"),{type:"line",data:{labels,datasets},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{x:{grid:{display:false},ticks:{color:"#8995a6",font:{size:10}}},y:{beginAtZero:true,grid:{color:"#eef1f6"},ticks:{color:"#8995a6",font:{size:10}}}}}});
  $("forecastLegend").innerHTML=datasets.map(d=>`<span style="--c:${d.borderColor}">${d.label}</span>`).join("");
}
$("csvFile").addEventListener("change",async e=>{
  const file=e.target.files[0];if(!file)return;
  const form=new FormData();form.append("file",file);
  try{const result=await api("/api/upload-sales",{method:"POST",body:form});notice(`${result.message} ${result.rows} rows across ${result.products} products.`);await loadDashboard();}
  catch(err){notice(err.message,true);}e.target.value="";
});
$("resetBtn").addEventListener("click",async()=>{try{await api("/api/reset-demo",{method:"POST"});notice("Demo dataset restored.");await loadDashboard();}catch(e){notice(e.message,true);}});
async function ask(question){if(!question.trim())return;$("answer").hidden=false;$("answer").textContent="Analyzing your business data...";$("askBtn").disabled=true;
  try{const r=await api("/api/assistant",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({question})});$("answer").textContent=r.answer+"\n\nSource: "+r.source;}
  catch(e){$("answer").textContent=e.message;}finally{$("askBtn").disabled=false;}
}
$("askBtn").addEventListener("click",()=>ask($("question").value));
$("question").addEventListener("keydown",e=>{if(e.key==="Enter")ask($("question").value);});
document.querySelectorAll(".suggestion").forEach(b=>b.addEventListener("click",()=>{$("question").value=b.textContent;ask(b.textContent);}));
loadDashboard();
