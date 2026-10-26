FROM node:22-alpine AS frontend

WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY combine_equity_trades.py trade_performance.py ./
COPY performance/ ./performance/
COPY webapp/ ./webapp/
COPY --from=frontend /web/dist /app/frontend/dist

ARG APP_VERSION=
ENV FINANCES_INVESTMENTS_DATA_DIR=/app/data \
    FINANCES_STATIC_DIR=/app/frontend/dist \
    APP_VERSION=${APP_VERSION} \
    PYTHONUNBUFFERED=1

EXPOSE 8000
USER 65534:65534
CMD ["uvicorn", "webapp.api:app", "--host", "0.0.0.0", "--port", "8000"]
