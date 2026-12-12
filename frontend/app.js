
let forecastChart;
let overviewChart;

const $ = id => document.getElementById(id);

const state = {
  products: [],
  inventory: [],
  delivery: [],
  forecasts: [],
  selectedProduct: null
};

const colors = ["#3675e8", "#8a63d2", "#20a47a", "#e1a13c", "#dc6c68"];

async function api(path, options = {}) {
  const response = await fetch(path, options);
  let data;

  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    throw new Error(data.detail || data.message || "Request failed");
  }

  return data;
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function number(value, decimals = 0) {
  const n = Number(value);
  return Number.isFinite(n)
    ? n.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      })
    : "—";
}

function statusClass(status) {
  return String(status || "unknown").toLowerCase().replaceAll(" ", "-");
}

function notice(message, error = false) {
  const element = $("notice");
  element.textContent = message;
  element.hidden = false;
  element.classList.toggle("error", error);
  window.scrollTo({ top: 0, behavior: "smooth" });
  setTimeout(() => element.hidden = true, 6000);
}

function showTab(tabName) {
  document.querySelectorAll(".tab-content").forEach(section => {
    section.classList.toggle("active", section.id === `tab-${tabName}`);
  });

  document.querySelectorAll(".nav").forEach(button => {
    button.classList.toggle("active", button.dataset.tab === tabName);
  });

  const pages = {
    overview: ["Business overview", "Monitor demand, inventory health and supplier delivery risks."],
    products: ["Product intelligence", "Search products and explore their business information."],
    forecast: ["Demand forecasting", "Explore machine-learning demand predictions."],
    inventory: ["Inventory intelligence", "Monitor stock levels and replenishment recommendations."],
    delivery: ["Supplier delivery risk", "Review supplier reliability and delivery risk estimates."],
    assistant: ["AI business assistant", "Get business insights using your current dashboard data."]
  };

  $("pageTitle").textContent = pages[tabName][0];
  $("pageDescription").textContent = pages[tabName][1];

  closeMobileMenu();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

document.querySelectorAll(".nav").forEach(button => {
  button.addEventListener("click", () => showTab(button.dataset.tab));
});

document.querySelectorAll("[data-go]").forEach(button => {
  button.addEventListener("click", () => showTab(button.dataset.go));
});

// Mobile navigation
function closeMobileMenu() {
  $("sidebar")?.classList.remove("open");
  document.querySelector(".sidebar")?.classList.remove("open");
  $("mobileOverlay").classList.remove("show");
}

$("menuToggle").addEventListener("click", () => {
  document.querySelector(".sidebar").classList.add("open");
  $("mobileOverlay").classList.add("show");
});

$("closeNav").addEventListener("click", closeMobileMenu);
$("mobileOverlay").addEventListener("click", closeMobileMenu);

// Dashboard data
async function loadDashboard() {
  try {
    const [summary, inventory, delivery, forecast, products] = await Promise.all([
      api("/api/summary"),
      api("/api/inventory"),
      api("/api/delivery-risk"),
      api("/api/forecast?horizon=7"),
      api("/api/products")
    ]);

    state.inventory = Array.isArray(inventory) ? inventory : [];
    state.delivery = Array.isArray(delivery) ? delivery : [];
    state.forecasts = forecast.results || [];
    state.products = Array.isArray(products) ? products : [];

    $("products").textContent = number(summary.products);
    $("units").textContent = number(summary.units_sold_30d);
    $("shortages").textContent = number(summary.shortage_risks);
    $("overstocks").textContent = number(summary.overstock_risks);

    renderOverviewInventory();
    renderProducts();
    renderInventory();
    renderDelivery();
    populateForecastSelect();
    renderOverviewChart();
    renderForecast();

  } catch (error) {
    notice(error.message, true);
  }
}

// Product helpers
function productId(product) {
  return product.product_id ?? product.id ?? "";
}

function productName(product) {
  return product.product_name ?? product.name ?? "Unnamed product";
}

function getInventory(product) {
  return state.inventory.find(item =>
    String(item.product_id ?? "") === String(productId(product)) &&
    productId(product) !== ""
  ) || state.inventory.find(item =>
    item.product_name === productName(product)
  );
}

function getForecast(product) {
  return state.forecasts.find(item =>
    String(item.product_id ?? "") === String(productId(product)) &&
    productId(product) !== ""
  ) || state.forecasts.find(item =>
    item.product_name === productName(product)
  );
}

// Products section
function renderProducts() {
  const query = $("productSearch").value.trim().toLowerCase();

  const filtered = state.products.filter(product => {
    return productName(product).toLowerCase().includes(query) ||
      String(productId(product)).toLowerCase().includes(query);
  });

  $("productCount").textContent =
    `${filtered.length} product${filtered.length === 1 ? "" : "s"} found`;

  $("productResults").innerHTML = filtered.length
    ? filtered.map(product => {
        const id = productId(product);
        const name = productName(product);
        const inventory = getInventory(product);

        return `
          <button class="product-card ${state.selectedProduct && String(productId(state.selectedProduct)) === String(id) ? "selected" : ""}"
            data-product-id="${escapeHTML(id)}">
            <span class="product-code">${escapeHTML(id || "Product")}</span>
            <h3>${escapeHTML(name)}</h3>
            <p>Current stock: ${inventory ? number(inventory.current_stock) + " units" : "Not available"}</p>
            <span class="card-arrow">View product details →</span>
          </button>`;
      }).join("")
    : `<div class="empty-state">No matching products found. Try another search.</div>`;

  document.querySelectorAll(".product-card").forEach(card => {
    card.addEventListener("click", () => {
      const product = state.products.find(item =>
        String(productId(item)) === card.dataset.productId
      );
      if (product) selectProduct(product);
    });
  });
}

function selectProduct(product) {
  state.selectedProduct = product;
  renderProducts();

  const inventory = getInventory(product);
  const forecast = getForecast(product);

  const forecastValues = forecast?.forecast || [];
  const predictedTotal = forecastValues.reduce(
    (sum, item) => sum + Number(item.predicted_units || 0), 0
  );

  $("productDetails").innerHTML = `
    <div class="detail-heading">
      <h3>${escapeHTML(productName(product))}</h3>
      <p>Product ID: ${escapeHTML(productId(product) || "Not available")}</p>
    </div>
    <div class="product-details-grid">
      <div class="detail-item">
        <small>Current stock</small>
        <strong>${inventory ? number(inventory.current_stock) : "—"}</strong>
      </div>
      <div class="detail-item">
        <small>Average daily demand</small>
        <strong>${inventory ? number(inventory.avg_daily_demand, 1) : "—"}</strong>
      </div>
      <div class="detail-item">
        <small>Days of stock</small>
        <strong>${inventory ? number(inventory.days_of_stock, 1) : "—"}</strong>
      </div>
      <div class="detail-item">
        <small>Suggested reorder</small>
        <strong>${inventory ? number(inventory.suggested_reorder) : "—"}</strong>
      </div>
      <div class="detail-item">
        <small>7-day predicted demand</small>
        <strong>${forecast ? number(predictedTotal) : "—"}</strong>
      </div>
      <div class="detail-item">
        <small>Inventory status</small>
        <strong>${inventory ? escapeHTML(inventory.status) : "—"}</strong>
      </div>
    </div>
    <p class="footnote">Product prices are not currently included in your dataset.</p>
  `;

  $("productDetailPanel").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("productSearch").addEventListener("input", renderProducts);

$("clearProductSearch").addEventListener("click", () => {
  $("productSearch").value = "";
  renderProducts();
});

// Overview inventory
function renderOverviewInventory() {
  $("overviewInventory").innerHTML = state.inventory.slice(0, 6).map(item => `
    <tr>
      <td><b>${escapeHTML(item.product_name)}</b></td>
      <td>${number(item.current_stock)}</td>
      <td>${number(item.avg_daily_demand, 1)}</td>
      <td>${number(item.days_of_stock, 1)} days</td>
      <td><span class="status ${statusClass(item.status)}">${escapeHTML(item.status)}</span></td>
    </tr>
  `).join("") || `<tr><td colspan="5">No inventory data available.</td></tr>`;
}

// Inventory section
function renderInventory() {
  const query = $("inventorySearch").value.trim().toLowerCase();
  const filter = $("inventoryFilter").value;

  const filtered = state.inventory.filter(item => {
    const text = `${item.product_name} ${item.product_id || ""}`.toLowerCase();
    const status = String(item.status || "").toLowerCase();

    return text.includes(query) &&
      (filter === "all" || status === filter);
  });

  $("inventoryTable").innerHTML = filtered.map(item => `
    <tr>
      <td><b>${escapeHTML(item.product_name)}</b></td>
      <td>${number(item.current_stock)}</td>
      <td>${number(item.avg_daily_demand, 1)}</td>
      <td>${number(item.days_of_stock, 1)} days</td>
      <td>${number(item.suggested_reorder)} units</td>
      <td><span class="status ${statusClass(item.status)}">${escapeHTML(item.status)}</span></td>
    </tr>
  `).join("") || `<tr><td colspan="6">No matching inventory records.</td></tr>`;

  $("inventoryCount").textContent = `${filtered.length} inventory records found`;

  $("invTotal").textContent = number(state.inventory.length);
  $("invShortage").textContent = number(
    state.inventory.filter(item =>
      ["shortage", "low"].includes(String(item.status).toLowerCase())
    ).length
  );
  $("invOverstock").textContent = number(
    state.inventory.filter(item =>
      String(item.status).toLowerCase() === "overstock"
    ).length
  );
}

$("inventorySearch").addEventListener("input", renderInventory);
$("inventoryFilter").addEventListener("change", renderInventory);

// Supplier delivery risk
function renderDelivery() {
  const query = $("deliverySearch").value.trim().toLowerCase();
  const filter = $("deliveryFilter").value;

  const filtered = state.delivery.filter(item => {
    const text = `${item.order_id} ${item.supplier}`.toLowerCase();
    const risk = String(item.risk || "").toLowerCase();

    return text.includes(query) && (filter === "all" || risk === filter);
  });

  $("deliveryTable").innerHTML = filtered.map(item => `
    <tr>
      <td>${escapeHTML(item.order_id)}</td>
      <td><b>${escapeHTML(item.supplier)}</b></td>
      <td>${number(item.distance_km)}</td>
      <td>${number(item.supplier_reliability, 2)}</td>
      <td>${number(Number(item.delay_probability) * 100, 1)}%</td>
      <td><span class="status ${statusClass(item.risk)}">${escapeHTML(item.risk)}</span></td>
    </tr>
  `).join("") || `<tr><td colspan="6">No matching supplier records.</td></tr>`;

  $("deliveryCount").textContent = `${filtered.length} supplier orders found`;
}

$("deliverySearch").addEventListener("input", renderDelivery);
$("deliveryFilter").addEventListener("change", renderDelivery);

// Forecast section
function populateForecastSelect() {
  const select = $("forecastSelect");
  const previous = select.value;

  select.innerHTML = `<option value="all">All products</option>` +
    state.products.map(product => `
      <option value="${escapeHTML(productId(product))}">
        ${escapeHTML(productName(product))}
      </option>
    `).join("");

  if ([...select.options].some(option => option.value === previous)) {
    select.value = previous;
  }
}

function getFilteredForecasts() {
  const query = $("forecastSearch").value.trim().toLowerCase();
  const selected = $("forecastSelect").value;

  return state.forecasts.filter(item => {
    const product = state.products.find(p =>
      productName(p) === item.product_name
    );

    const id = product ? productId(product) : item.product_id || "";
    const text = `${item.product_name} ${id}`.toLowerCase();

    return text.includes(query) &&
      (selected === "all" || String(id) === selected);
  });
}

function renderForecast() {
  const results = getFilteredForecasts();

  if (!results.length) {
    $("forecastLegend").innerHTML = "";
    $("forecastDetails").innerHTML =
      `<div class="empty-state">No forecast results found for this product.</div>`;

    if (forecastChart) {
      forecastChart.destroy();
      forecastChart = null;
    }
    return;
  }

  const labels = results[0].forecast.map(item => item.date.slice(5));

  const datasets = results.map((product, index) => ({
    label: product.product_name,
    data: product.forecast.map(item => item.predicted_units),
    borderColor: colors[index % colors.length],
    backgroundColor: colors[index % colors.length],
    borderWidth: 2,
    tension: .35,
    pointRadius: 3
  }));

  if (forecastChart) forecastChart.destroy();

  forecastChart = new Chart($("forecastChart"), {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { intersect: false, mode: "index" },
      plugins: {
        legend: { display: false },
        tooltip: { enabled: true }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: "#8995a6", font: { size: 10 } }
        },
        y: {
          beginAtZero: true,
          grid: { color: "#eef1f6" },
          ticks: { color: "#8995a6", font: { size: 10 } }
        }
      }
    }
  });

  $("forecastLegend").innerHTML = datasets.map(dataset =>
    `<span style="--c:${dataset.borderColor}">${escapeHTML(dataset.label)}</span>`
  ).join("");

  if (results.length === 1) {
    $("forecastDetails").innerHTML = results[0].forecast.map(item => `
      <div class="forecast-day">
        <small>${escapeHTML(item.date)}</small>
        <strong>${number(item.predicted_units)} units</strong>
      </div>
    `).join("");
  } else {
    $("forecastDetails").innerHTML = `
      <div class="empty-state">Showing forecasts for ${results.length} products. Select one product to view its daily prediction details.</div>
    `;
  }
}

$("forecastSearch").addEventListener("input", () => {
  $("forecastSelect").value = "all";
  renderForecast();
});

$("forecastSelect").addEventListener("change", renderForecast);

// Overview forecast chart
function renderOverviewChart() {
  if (!state.forecasts.length || typeof Chart === "undefined") return;

  const labels = state.forecasts[0].forecast.map(item => item.date.slice(5));

  const datasets = state.forecasts.map((product, index) => ({
    label: product.product_name,
    data: product.forecast.map(item => item.predicted_units),
    borderColor: colors[index % colors.length],
    backgroundColor: colors[index % colors.length],
    borderWidth: 2,
    tension: .35,
    pointRadius: 2
  }));

  if (overviewChart) overviewChart.destroy();

  overviewChart = new Chart($("overviewChart"), {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom", labels: { boxWidth: 8, font: { size: 10 } } } },
      scales: {
        x: { grid: { display: false } },
        y: { beginAtZero: true }
      }
    }
  });
}

// CSV upload
$("csvFile").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;

  const form = new FormData();
  form.append("file", file);

  try {
    const result = await api("/api/upload-sales", {
      method: "POST",
      body: form
    });

    notice(`${result.message} ${result.rows} rows across ${result.products} products.`);
    await loadDashboard();
  } catch (error) {
    notice(error.message, true);
  }

  event.target.value = "";
});

// Reset demo
$("resetBtn").addEventListener("click", async () => {
  if (!confirm("Are you sure you want to restore the demo dataset?")) return;

  try {
    await api("/api/reset-demo", { method: "POST" });
    notice("Demo dataset restored successfully.");
    await loadDashboard();
  } catch (error) {
    notice(error.message, true);
  }
});

// AI Assistant
async function ask(question) {
  if (!question.trim()) return;

  $("answer").hidden = false;
  $("answer").textContent = "Analyzing your business data...";
  $("askBtn").disabled = true;

  try {
    const result = await api("/api/assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question })
    });

    $("answer").textContent = result.answer + "\n\nSource: " + result.source;
  } catch (error) {
    $("answer").textContent = error.message;
  } finally {
    $("askBtn").disabled = false;
  }
}

$("askBtn").addEventListener("click", () => ask($("question").value));

$("question").addEventListener("keydown", event => {
  if (event.key === "Enter") ask($("question").value);
});

document.querySelectorAll(".suggestion").forEach(button => {
  button.addEventListener("click", () => {
    $("question").value = button.textContent;
    ask(button.textContent);
  });
});

// Initial load
loadDashboard();
