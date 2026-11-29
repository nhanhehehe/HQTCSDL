"""Load the repository's CLI simulator rules from a Backend working directory."""

import sys
from importlib import import_module
from pathlib import Path

# README khởi chạy uvicorn trong backend/, còn package tools nằm ở gốc repo.
# Đưa gốc source đã tin cậy vào import path để Web và CLI dùng đúng một bộ quy tắc.
REPOSITORY_ROOT = Path(__file__).resolve().parents[4]
if str(REPOSITORY_ROOT) not in sys.path:
    sys.path.insert(0, str(REPOSITORY_ROOT))

GatewaySimulatorClient = import_module("tools.gateway_simulator.client").GatewaySimulatorClient
DurableQueueStore = import_module("tools.gateway_simulator.queue_store").DurableQueueStore
