
from pathlib import Path
from datetime import timedelta
from urllib.parse import urlparse, unquote
import io
import json
import os

import numpy as np
import pandas as pd
from dotenv import load_dotenv
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from sklearn.ensemble import RandomForestRegressor, RandomForestClassifier


# =========================================================
# CONFIGURATION
# =========================================================

BASE_DIR = Path(__file__).resolve().parent
ROOT = BASE_DIR.parent

DATA_DIR = ROOT / "data"
FRONTEND_DIR = ROOT / "frontend"

SALES_PATH = DATA_DIR / "sample_sales.csv"
ORDERS_PATH = DATA_DIR / "sample_orders.csv"

load_dotenv(BASE_DIR / ".env")

DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()


# =========================================================
# SALES DATA VALIDATION
# =========================================================

def clean_sales(df: pd.DataFrame) -> pd.DataFrame:
    required = {
        "date",
        "product_id",
        "product_name",
        "units_sold",
        "current_stock"
    }

    missing = required - set(df.columns)

    if missing:
        raise ValueError(
            "Sales CSV is missing columns: "
            + ", ".join(sorted(missing))
        )

    df = df.copy()

    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df["units_sold"] = pd.to_numeric(
        df["units_sold"], errors="coerce"
    )
    df["current_stock"] = pd.to_numeric(
        df["current_stock"], errors="coerce"
    )

    df = df.dropna(
        subset=[
            "date",
            "product_id",
            "product_name",
            "units_sold",
            "current_stock"
        ]
    )

    if df.empty:
        raise ValueError("No valid sales rows were found.")

    if (df["units_sold"] < 0).any():
        raise ValueError("Units sold cannot be negative.")

    if (df["current_stock"] < 0).any():
        raise ValueError("Current stock cannot be negative.")

    return df.sort_values("date").reset_index(drop=True)


# =========================================================
# INITIAL DEMO DATA
# =========================================================

def load_demo_data():
    if not SALES_PATH.exists():
        raise RuntimeError(
            f"Sales demo file not found: {SALES_PATH}"
        )

    if not ORDERS_PATH.exists():
        raise RuntimeError(
            f"Orders demo file not found: {ORDERS_PATH}"
        )

    sales = pd.read_csv(
        SALES_PATH,
        parse_dates=["date"]
    )

    orders = pd.read_csv(ORDERS_PATH)

    return clean_sales(sales), orders


# Correct placement: clean_sales() is defined before this call.
sales_df, orders_df = load_demo_data()


# =========================================================
# FASTAPI APPLICATION
# =========================================================

app = FastAPI(
    title="SupplyChain AI",
    description="AI-powered supply chain forecasting and risk management",
    version="1.1.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"]
)


# =========================================================
# SUPABASE DATABASE CONNECTION
# Uses pg8000 and Supabase Session Pooler
# =========================================================

def db_connect():
    if not DATABASE_URL:
        raise RuntimeError(
            "DATABASE_URL is missing. Add it to backend/.env."
        )

    import pg8000

    parsed = urlparse(DATABASE_URL)

    if not parsed.hostname or not parsed.username:
        raise RuntimeError(
            "DATABASE_URL is invalid. Check your Supabase Session Pooler URI."
        )

    return pg8000.connect(
        host=parsed.hostname,
        port=parsed.port or 5432,
        database=parsed.path.lstrip("/") or "postgres",
        user=unquote(parsed.username),
        password=unquote(parsed.password or ""),
        ssl_context=True,
        timeout=15
    )


def decode_json_data(value):
    if isinstance(value, str):
        return json.loads(value)

    return value


def save_database_data(sales, orders):
    conn = db_connect()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS public.supplychain_datasets (
                id TEXT PRIMARY KEY,
                sales_data JSONB NOT NULL,
                orders_data JSONB NOT NULL,
                updated_at TIMESTAMPTZ DEFAULT NOW()
            )
        """)

        cursor.execute("""
            INSERT INTO public.supplychain_datasets
                (id, sales_data, orders_data, updated_at)
            VALUES
                ('main', %s::jsonb, %s::jsonb, NOW())
            ON CONFLICT (id)
            DO UPDATE SET
                sales_data = EXCLUDED.sales_data,
                orders_data = EXCLUDED.orders_data,
                updated_at = NOW()
        """, (
            sales.to_json(
                orient="records",
                date_format="iso"
            ),
            orders.to_json(orient="records")
        ))

        conn.commit()

    except Exception:
        conn.rollback()
        raise

    finally:
        conn.close()


def load_database_data():
    global sales_df, orders_df

    conn = db_connect()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS public.supplychain_datasets (
                id TEXT PRIMARY KEY,
                sales_data JSONB NOT NULL,
                orders_data JSONB NOT NULL,
                updated_at TIMESTAMPTZ DEFAULT NOW()
            )
        """)

        cursor.execute("""
            SELECT sales_data, orders_data
            FROM public.supplychain_datasets
            WHERE id = 'main'
        """)

        record = cursor.fetchone()

        if record is None:
            cursor.execute("""
                INSERT INTO public.supplychain_datasets
                    (id, sales_data, orders_data, updated_at)
                VALUES
                    ('main', %s::jsonb, %s::jsonb, NOW())
            """, (
                sales_df.to_json(
                    orient="records",
                    date_format="iso"
                ),
                orders_df.to_json(orient="records")
            ))

            conn.commit()

        else:
            saved_sales = decode_json_data(record[0])
            saved_orders = decode_json_data(record[1])

            new_sales = pd.DataFrame(saved_sales)
            new_orders = pd.DataFrame(saved_orders)

            if new_sales.empty:
                raise RuntimeError(
                    "Supabase contains an empty sales dataset."
                )

            sales_df = clean_sales(new_sales)
            orders_df = new_orders

    except Exception:
        conn.rollback()
        raise

    finally:
        conn.close()


# =========================================================
# DATABASE MIDDLEWARE
# =========================================================

@app.middleware("http")
async def database_middleware(request, call_next):
    if (
        DATABASE_URL
        and request.url.path.startswith("/api/")
        and request.url.path != "/api/health"
    ):
        try:
            load_database_data()

        except Exception as exc:
            return JSONResponse(
                status_code=503,
                content={
                    "detail": (
                        "Supabase database connection failed. "
                        "Check DATABASE_URL and Session Pooler settings. "
                        f"Details: {str(exc)}"
                    )
                }
            )

    return await call_next(request)


# =========================================================
# DEMAND FORECASTING
# =========================================================

def make_features(series: pd.Series) -> pd.DataFrame:
    frame = pd.DataFrame({
        "y": series.astype(float)
    })

    frame["dow"] = frame.index.dayofweek
    frame["month"] = frame.index.month

    for lag in (1, 7, 14):
        frame[f"lag_{lag}"] = frame["y"].shift(lag)

    frame["roll7"] = frame["y"].shift(1).rolling(7).mean()
    frame["roll14"] = frame["y"].shift(1).rolling(14).mean()

    return frame.dropna()


def forecast_product(
    group: pd.DataFrame,
    horizon: int = 7
):
    daily = (
        group.groupby("date")["units_sold"]
        .sum()
        .asfreq("D", fill_value=0)
        .sort_index()
    )

    if len(daily) < 22:
        raise ValueError(
            f"At least 22 days of history are needed for "
            f"{group['product_name'].iloc[0]}."
        )

    features = make_features(daily)

    if features.empty:
        raise ValueError(
            "Not enough historical data to train the model."
        )

    X = features.drop(columns="y")
    y = features["y"]

    model = RandomForestRegressor(
        n_estimators=120,
        max_depth=8,
        random_state=42
    )

    model.fit(X, y)

    history = daily.copy()
    output = []

    for _ in range(horizon):
        next_date = history.index[-1] + timedelta(days=1)

        row = {
            "dow": next_date.dayofweek,
            "month": next_date.month,
            "lag_1": float(history.iloc[-1]),
            "lag_7": float(history.iloc[-7]),
            "lag_14": float(history.iloc[-14]),
            "roll7": float(history.iloc[-7:].mean()),
            "roll14": float(history.iloc[-14:].mean())
        }

        prediction = max(
            0.0,
            float(model.predict(pd.DataFrame([row]))[0])
        )

        output.append({
            "date": next_date.strftime("%Y-%m-%d"),
            "predicted_units": round(prediction, 1)
        })

        history.loc[next_date] = prediction

    return output


# =========================================================
# SUPPLIER DELIVERY RISK
# =========================================================

def build_delivery_model(data: pd.DataFrame):
    required = {
        "distance_km",
        "order_value",
        "supplier_reliability",
        "weather_score",
        "actual_delay_days"
    }

    missing = required - set(data.columns)

    if missing:
        raise ValueError(
            "Orders CSV is missing columns: "
            + ", ".join(sorted(missing))
        )

    feature_columns = [
        "distance_km",
        "order_value",
        "supplier_reliability",
        "weather_score"
    ]

    X = data[feature_columns].apply(
        pd.to_numeric,
        errors="coerce"
    )

    y = (
        pd.to_numeric(
            data["actual_delay_days"],
            errors="coerce"
        ) > 0
    ).astype(int)

    valid = X.notna().all(axis=1) & y.notna()

    X = X.loc[valid]
    y = y.loc[valid]

    if len(X) < 2 or y.nunique() < 2:
        raise ValueError(
            "Delivery data must include both delayed "
            "and on-time examples."
        )

    model = RandomForestClassifier(
        n_estimators=120,
        max_depth=6,
        random_state=42,
        class_weight="balanced"
    )

    model.fit(X, y)

    return model, X


# =========================================================
# INVENTORY INTELLIGENCE
# =========================================================

def inventory_status(data: pd.DataFrame):
    latest = (
        data.sort_values("date")
        .groupby("product_id")
        .tail(1)
        .copy()
    )

    average_demand = (
        data.groupby("product_id")["units_sold"]
        .mean()
    )

    latest["avg_daily_demand"] = (
        latest["product_id"].map(average_demand)
    )

    latest["days_of_stock"] = latest.apply(
        lambda row:
            float(row["current_stock"])
            / max(float(row["avg_daily_demand"]), 0.1),
        axis=1
    )

    def get_status(days):
        if days < 7:
            return "Shortage risk"

        if days > 45:
            return "Overstock risk"

        return "Healthy"

    latest["status"] = (
        latest["days_of_stock"].apply(get_status)
    )

    latest["suggested_reorder"] = np.maximum(
        0,
        np.ceil(
            latest["avg_daily_demand"] * 14
            - latest["current_stock"]
        )
    ).astype(int)

    return latest


# =========================================================
# REQUEST MODEL
# =========================================================

class AssistantRequest(BaseModel):
    question: str = Field(
        min_length=2,
        max_length=2000
    )


# =========================================================
# HEALTH CHECK
# =========================================================

@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "app": "SupplyChain AI",
        "database_configured": bool(DATABASE_URL),
        "gemini_configured": bool(GEMINI_API_KEY)
    }


# =========================================================
# DASHBOARD SUMMARY
# =========================================================

@app.get("/api/summary")
def summary():
    if sales_df.empty:
        raise HTTPException(
            400,
            "No sales data is available."
        )

    inventory = inventory_status(sales_df)
    latest_date = sales_df["date"].max()

    last_30_days = sales_df[
        sales_df["date"] >= (
            latest_date - pd.Timedelta(days=29)
        )
    ]

    return {
        "products": int(
            sales_df["product_id"].nunique()
        ),
        "sales_rows": int(len(sales_df)),
        "units_sold_30d": int(
            last_30_days["units_sold"].sum()
        ),
        "shortage_risks": int(
            (inventory["status"] == "Shortage risk").sum()
        ),
        "overstock_risks": int(
            (inventory["status"] == "Overstock risk").sum()
        ),
        "latest_date": str(latest_date.date())
    }


# =========================================================
# PRODUCTS API
# =========================================================

@app.get("/api/products")
def products():
    result = (
        sales_df[
            ["product_id", "product_name"]
        ]
        .drop_duplicates()
        .to_dict("records")
    )

    return sorted(
        result,
        key=lambda item: str(
            item["product_name"]
        ).lower()
    )


# =========================================================
# FORECAST API
# =========================================================

@app.get("/api/forecast")
def forecast(horizon: int = 7):
    if horizon < 1 or horizon > 14:
        raise HTTPException(
            400,
            "Forecast horizon must be between 1 and 14 days."
        )

    results = []
    warnings = []

    for product_id, group in sales_df.groupby("product_id"):
        try:
            results.append({
                "product_id": str(product_id),
                "product_name": str(
                    group["product_name"].iloc[0]
                ),
                "forecast": forecast_product(
                    group,
                    horizon
                )
            })

        except ValueError as exc:
            warnings.append(str(exc))

    return {
        "horizon": horizon,
        "results": results,
        "warnings": warnings
    }


# =========================================================
# INVENTORY API
# =========================================================

@app.get("/api/inventory")
def inventory():
    rows = (
        inventory_status(sales_df)
        .replace({np.nan: None})
        .to_dict("records")
    )

    for row in rows:
        row["date"] = str(
            pd.Timestamp(row["date"]).date()
        )

        for key, value in list(row.items()):
            if isinstance(value, (np.integer,)):
                row[key] = int(value)

            elif isinstance(value, (np.floating,)):
                row[key] = round(float(value), 2)

    return rows


# =========================================================
# DELIVERY RISK API
# =========================================================

@app.get("/api/delivery-risk")
def delivery_risk():
    try:
        model, features = build_delivery_model(orders_df)

        probabilities = model.predict_proba(features)[:, 1]

        rows = orders_df.loc[features.index].copy()

        rows["delay_probability"] = probabilities

        rows["risk"] = np.where(
            probabilities >= 0.65,
            "High",
            np.where(
                probabilities >= 0.35,
                "Medium",
                "Low"
            )
        )

        columns = [
            "order_id",
            "supplier",
            "distance_km",
            "supplier_reliability",
            "delay_probability",
            "risk"
        ]

        missing = set(columns) - set(rows.columns)

        if missing:
            raise ValueError(
                "Orders CSV is missing columns: "
                + ", ".join(sorted(missing))
            )

        return rows[columns].round(3).to_dict("records")

    except (ValueError, KeyError) as exc:
        raise HTTPException(400, str(exc))


# =========================================================
# SALES CSV UPLOAD
# =========================================================

@app.post("/api/upload-sales")
async def upload_sales(file: UploadFile = File(...)):
    global sales_df

    if (
        not file.filename
        or not file.filename.lower().endswith(".csv")
    ):
        raise HTTPException(
            400,
            "Please upload a CSV file."
        )

    try:
        content = await file.read()

        candidate = clean_sales(
            pd.read_csv(io.BytesIO(content))
        )

        if DATABASE_URL:
            try:
                save_database_data(
                    candidate,
                    orders_df
                )

            except Exception as exc:
                raise HTTPException(
                    503,
                    f"Could not save uploaded data to Supabase: {str(exc)}"
                )

        sales_df = candidate

        return {
            "message": "Sales data loaded successfully.",
            "rows": int(len(candidate)),
            "products": int(
                candidate["product_id"].nunique()
            ),
            "database_saved": bool(DATABASE_URL)
        }

    except HTTPException:
        raise

    except Exception as exc:
        raise HTTPException(
            400,
            f"Could not process CSV file: {str(exc)}"
        )

    finally:
        await file.close()


# =========================================================
# RULE-BASED AI FALLBACK
# =========================================================

def local_answer(question, context):
    inventory_rows = context["inventory"]

    risks = [
        item for item in inventory_rows
        if item["status"] != "Healthy"
    ]

    if not risks:
        insight = (
            "The current inventory snapshot shows no products "
            "classified as shortage or overstock risk."
        )

    else:
        insight = (
            "Inventory items needing attention: "
            + "; ".join(
                (
                    f"{item['product_name']} "
                    f"({item['status']}, "
                    f"about {item['days_of_stock']:.1f} days of stock; "
                    f"suggested reorder "
                    f"{item['suggested_reorder']} units)"
                )
                for item in risks
            )
        )

    return (
        f"Based on the uploaded dataset: {insight}\n"
        f"There are {context['summary']['products']} products "
        f"and {context['summary']['units_sold_30d']} units sold "
        "in the latest 30-day period.\n"
        "Review high-risk supplier orders before confirming "
        "replenishment. These are screening recommendations, "
        "not guaranteed outcomes."
    )


# =========================================================
# GEMINI BUSINESS ASSISTANT
# =========================================================

@app.post("/api/assistant")
async def assistant(request: AssistantRequest):
    inventory_rows = inventory_status(sales_df)

    forecast_rows = []

    for _, group in sales_df.groupby("product_id"):
        try:
            forecast_rows.append({
                "product_name": str(
                    group["product_name"].iloc[0]
                ),
                "forecast": forecast_product(group, 7)
            })

        except ValueError:
            continue

    try:
        delivery_rows = delivery_risk()

    except HTTPException:
        delivery_rows = []

    context = {
        "summary": summary(),

        "inventory": (
            inventory_rows[
                [
                    "product_name",
                    "current_stock",
                    "avg_daily_demand",
                    "days_of_stock",
                    "status",
                    "suggested_reorder"
                ]
            ]
            .round(2)
            .to_dict("records")
        ),

        "seven_day_forecast": forecast_rows,

        "delivery_risk": delivery_rows
    }

    fallback = local_answer(
        request.question,
        context
    )

    if not GEMINI_API_KEY:
        return {
            "answer": fallback,
            "source": (
                "Rule-based fallback. "
                "Add GEMINI_API_KEY to enable Gemini."
            )
        }

    try:
        from google import genai

        client = genai.Client(
            api_key=GEMINI_API_KEY
        )

        prompt = (
            "You are SupplyChain AI, a professional supply-chain "
            "business analyst. Answer the user's question using "
            "only the supplied business data. Do not invent figures "
            "or claim predictions are guaranteed. Explain important "
            "risks and give concise, practical recommendations. "
            "If the data does not contain the answer, say so.\n\n"
            f"BUSINESS DATA:\n{json.dumps(context, default=str)}\n\n"
            f"USER QUESTION:\n{request.question}"
        )

        response = client.models.generate_content(
            model="gemini-3.5-flash-lite",
            contents=prompt
        )

        answer = response.text or fallback

        return {
            "answer": answer,
            "source": "Gemini"
        }

    except Exception as exc:
        return {
            "answer": (
                fallback
                + "\n\nGemini connection issue: "
                + str(exc)
            ),
            "source": "Local fallback"
        }


# =========================================================
# RESET DEMO DATA
# =========================================================

@app.post("/api/reset-demo")
def reset_demo():
    global sales_df, orders_df

    try:
        demo_sales, demo_orders = load_demo_data()

        if DATABASE_URL:
            try:
                save_database_data(
                    demo_sales,
                    demo_orders
                )

            except Exception as exc:
                raise HTTPException(
                    503,
                    f"Could not reset Supabase data: {str(exc)}"
                )

        sales_df = demo_sales
        orders_df = demo_orders

        return {
            "message": "Demo data restored successfully.",
            "database_saved": bool(DATABASE_URL)
        }

    except HTTPException:
        raise

    except Exception as exc:
        raise HTTPException(
            500,
            f"Could not restore demo data: {str(exc)}"
        )


# =========================================================
# FRONTEND
# =========================================================

if FRONTEND_DIR.exists():
    app.mount(
        "/static",
        StaticFiles(directory=str(FRONTEND_DIR)),
        name="static"
    )

    @app.get("/")
    def home():
        index_file = FRONTEND_DIR / "index.html"

        if not index_file.exists():
            raise HTTPException(
                404,
                "Frontend index.html was not found."
            )

        return FileResponse(index_file)

else:
    @app.get("/")
    def home():
        return {
            "app": "SupplyChain AI",
            "message": (
                "Backend is running. "
                "Frontend directory was not found."
            )
        }
