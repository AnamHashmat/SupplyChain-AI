# SupplyChain AI

An MVP business intelligence dashboard for demand forecasting, inventory risk screening, supplier delivery risk prediction, and AI-assisted business recommendations.

## Features
- Upload a sales CSV and analyze products.
- Seven-day demand forecast using a Scikit-learn Random Forest regressor.
- Inventory coverage and reorder suggestions.
- Supplier delivery delay classification using a Random Forest classifier.
- Business assistant grounded in dashboard metrics. Add a Gemini API key to enable Gemini; otherwise a local rule-based fallback is used.
- Demo datasets included.

## Requirements
- Python 3.10 or newer
- VS Code (recommended)

## Run locally (Windows PowerShell)
```powershell
cd backend
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env
uvicorn main:app --reload
```
Open http://127.0.0.1:8000

If PowerShell blocks activation, run:
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.venv\Scripts\Activate.ps1
```

## Run locally (Git Bash / macOS / Linux)
```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn main:app --reload
```

## Sales CSV format
Required columns:
`date,product_id,product_name,units_sold,current_stock`

Dates should be valid dates. Use at least 22 days of history per product for forecasting. `current_stock` should represent the latest known stock for that product; this MVP uses the most recent row for the inventory snapshot.

## Demo supplier order data
`data/sample_orders.csv` contains:
`order_id,supplier,distance_km,order_value,supplier_reliability,weather_score,actual_delay_days`

` supplier_reliability` is a numeric score from 0 to 1, where higher means more reliable. `weather_score` is a simple demo severity score from 0 to 10. This is illustrative hackathon data, not a validated real-world risk model.

## API documentation
When the server is running, visit http://127.0.0.1:8000/docs

## Important MVP limitations
- The included datasets are synthetic demonstration data, not real company records.
- Forecast and delay outputs are model estimates, not guarantees. Validate with representative historical business data before operational use.
- Supabase credentials are reserved in `.env.example`, but persistent Supabase storage is not connected in this initial MVP.
- For deployment, host the static frontend on Vercel and the FastAPI backend on a separate Python-compatible host. Configure the frontend API base URL before deploying separately. Local development serves both from FastAPI.
