
PYTHON ?= python3
API_PORT ?= 8000  # API: http://127.0.0.1:8000
WEB_PORT ?= 5173  # UI:  http://127.0.0.1:5173

CORE_INFRA ?= $(abspath ../homelab-core-infra)
SEAL_DIR ?= $(CORE_INFRA)/finance-investments
NAMESPACE ?= finance-investments
SECRET_NAME ?= finance-investments-data
KUBESEAL_CONTROLLER_NAME ?= sealed-secrets-controller
KUBESEAL_CONTROLLER_NAMESPACE ?= kube-system

.PHONY: run setup pipeline combine performance serve seal demo

run: pipeline serve

setup:
	@test -x venv/bin/python || $(PYTHON) -m venv venv
	@if ! ./venv/bin/python -c "import uvicorn, pypdf" >/dev/null 2>&1; then \
		./venv/bin/pip install -r requirements.txt; \
	fi
	@test -x frontend/node_modules/.bin/vite || (cd frontend && npm ci)

pipeline: setup
	@set -e; \
	found=0; \
	for d in statements/*/; do \
	  [ -d "$$d" ] || continue; \
	  id=$$(basename "$$d"); \
	  if ! find "$$d" \( -name '*.csv' -o -name '*.CSV' \) -print -quit | grep -q .; then \
	    echo "skip $$id (no statement CSVs)"; \
	    continue; \
	  fi; \
	  found=1; \
	  mkdir -p "performance_out/$$id"; \
	  echo "== $$id =="; \
	  ./venv/bin/python3 combine_equity_trades.py "$$d" -o "performance_out/$$id/combined_equity_trades_usd.csv"; \
	  ./venv/bin/python3 trade_performance.py -q -i "performance_out/$$id/combined_equity_trades_usd.csv" -o "performance_out/$$id"; \
	done; \
	if [ "$$found" -eq 0 ]; then echo "no portfolios with statements"; exit 1; fi

combine: pipeline

performance: pipeline

serve: setup
	@echo "API  http://127.0.0.1:$(API_PORT)"
	@echo "UI   http://127.0.0.1:$(WEB_PORT)"
	@api=0; web=0; \
	cleanup() { \
	  trap '' INT TERM EXIT; \
	  if [ "$$api" -ne 0 ]; then kill "$$api" 2>/dev/null || true; fi; \
	  if [ "$$web" -ne 0 ]; then kill "$$web" 2>/dev/null || true; fi; \
	  wait 2>/dev/null || true; \
	}; \
	trap 'cleanup; exit 130' INT TERM; \
	trap 'cleanup' EXIT; \
	( exec ./venv/bin/uvicorn webapp.api:app --reload --port $(API_PORT) ) & api=$$!; \
	( cd frontend && exec ./node_modules/.bin/vite --host 127.0.0.1 --port $(WEB_PORT) --strictPort ) & web=$$!; \
	while kill -0 "$$api" 2>/dev/null && kill -0 "$$web" 2>/dev/null; do sleep 1; done; \
	exit 1

seal: pipeline
	@data=; \
	for d in performance_out/*/; do \
	  if [ -f "$${d}performance_summary.json" ]; then data=$${d%/}; break; fi; \
	done; \
	if [ -z "$$data" ] && [ -f performance_out/performance_summary.json ]; then data=performance_out; fi; \
	test -f "$$data/performance_summary.json" || (echo "missing $$data/performance_summary.json" && exit 1); \
	test -d "$(SEAL_DIR)" || (echo "missing $(SEAL_DIR) — clone homelab-core-infra next to this repo" && exit 1); \
	mkdir -p "$(SEAL_DIR)"; \
	kubectl create secret generic $(SECRET_NAME) \
		--namespace=$(NAMESPACE) \
		--from-file=performance_summary.json=$$data/performance_summary.json \
		--from-file=performance_series.csv=$$data/performance_series.csv \
		--from-file=performance_lots.csv=$$data/performance_lots.csv \
		--from-file=combined_equity_trades_usd.csv=$$data/combined_equity_trades_usd.csv \
		--dry-run=client -o yaml > "$(SEAL_DIR)/secret.yaml"; \
	kubeseal \
		--controller-name=$(KUBESEAL_CONTROLLER_NAME) \
		--controller-namespace=$(KUBESEAL_CONTROLLER_NAMESPACE) \
		--format=yaml \
		< "$(SEAL_DIR)/secret.yaml" \
		> "$(SEAL_DIR)/sealed-$(SECRET_NAME).yaml"; \
	echo "Wrote $(SEAL_DIR)/secret.yaml (gitignored)"; \
	echo "Wrote $(SEAL_DIR)/sealed-$(SECRET_NAME).yaml"

IMAGE ?= harbor.home.chaewon.io/kaiweimo/finance-investments:dev

.PHONY: docker docker-run
docker:
	docker build -t $(IMAGE) .

docker-run: docker
	docker run --rm -p 127.0.0.1:$(API_PORT):8000 $(if $(wildcard performance_out/.),-v $(CURDIR)/performance_out:/app/data:ro,) $(IMAGE)
