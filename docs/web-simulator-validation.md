# Kiểm chứng Web Gateway Simulator — issue #34

Ngày 30/11/2026, nhánh `feat/34-web-simulator`, Windows PowerShell. Báo cáo này chỉ ghi kết quả mới của `/simulator`. [Bằng chứng issue #33](simulator-e2e-validation.md) thuộc CLI/HTTP/SQL và Edge trước khi có trang web; các kết quả đó không được tính là ca web mới đạt.

## 1. Kết quả đã chạy

| Nhóm | Môi trường và lệnh | Trạng thái | Quan sát |
| --- | --- | --- | --- |
| Python lint | `backend/.venv/Scripts/ruff.exe check .` | **PASS** | Không có lỗi Ruff. |
| Backend offline | `backend/.venv/Scripts/pytest.exe -q` | **PASS** | 187 passed, 20 SQL opt-in skipped, 1 cảnh báo deprecation của Starlette TestClient. |
| Web API và CLI regression | `backend/.venv/Scripts/pytest.exe -q tests/test_simulator_workspace.py tests/test_gateway_simulator.py` | **PASS** | 28 passed: workspace, queue, ACK2/operation, mất phản hồi, restart, ownership, generation, timeline, HTTP route và CLI cũ. |
| Frontend | `frontend: npm test` | **PASS** | 39 passed, gồm mẫu biên và replay dùng mốc đã lưu. |
| Typecheck/build | `frontend: npm run typecheck`, `npm run build` | **PASS** | TypeScript và Vite build thành công. Vite báo chunk biểu đồ hơn 500 kB. |

Kiểm HTTP route dùng `TestClient`, fake SQL session và `httpx.MockTransport`, không phải SQL Server thật. Test gửi một batch qua route `/api/v1/simulator/workspaces/{id}/send`, đọc operation bằng GET và tạo lại service trên cùng file để xác nhận queue, operation, timeline và checks còn nguyên. Test còn kiểm API key không nằm trong response hoặc workspace JSON. Backend test cũng kiểm Origin/client/CSRF/session guard và writer lock; các kết quả giả lập này **không** chứng minh cảnh báo worker hoặc CSV trên DB thật.

## 2. Ca chưa chạy trên môi trường này

| Nhóm | Trạng thái | Điều kiện còn thiếu |
| --- | --- | --- |
| Smoke HTTP/SQL thật cho web workspace/API và `test_sql_simulator_e2e.py` | **BLOCKED** | Không có `backend/.env`, `HQ_AUTH_TEST_DATABASE_URL` hoặc `HQ_RUN_SQL_TESTS`; `pyodbc.drivers()` không thấy Microsoft ODBC Driver 18/17. `sqlcmd -S localhost` và `.\\SQLEXPRESS` đều dừng trước kết nối vì ODBC Driver 17 không có. Chưa chạy ghi fixture vào DB. |
| Edge đi từ `/simulator` đến Dashboard, lịch sử, Giám sát, Cảnh báo và CSV | **NOT RUN** | Chưa có Backend kết nối DB test và tài khoản/fixture để thao tác. Không dùng kết quả Edge của issue #33 để đánh dấu PASS. |
| Replay, TIMEOUT, CSV snapshot, archive/restore qua UI mới | **NOT RUN** | Cần worker và DB test thật, sau đó thao tác theo [hướng dẫn chạy lại](agent/test.md). |

## 3. Cách hoàn tất nghiệm thu thật

1. Cài Microsoft ODBC Driver 18 for SQL Server và cấu hình `backend/.env` cho DB test riêng. Đặt `HQ_ENV=test`, bật `HQ_SIMULATOR_ENABLED`, khai báo `HQ_SIMULATOR_EXPECT_DATABASE` đúng `DB_NAME()`, URL ingestion loopback, worker và secret theo [README](../README.md#web-gateway-simulator-trên-db-test). Xác minh Alembic revision `e7c4b6a10d53` trước khi ghi.
2. Chạy smoke SQL opt-in theo [tools/README.md](../tools/README.md#4-chạy-tự-động-và-dọn-fixture). Dừng worker Edge đang dùng cùng DB trước lượt này. Sau đó mở Backend/Frontend một process và dùng Edge vào `/simulator`, thực hiện từng ca trong [docs/agent/test.md](agent/test.md).
3. Ghi trạng thái từng bước sau khi xem ACK2, bản đo, episode/audit và CSV thật; chụp bằng chứng không chứa key, URL credential hoặc dữ liệu ngoài fixture. Dọn đúng fixture của lượt kiểm và ghi lại số ca PASS/FAIL/BLOCKED. Chỉ khi các bước này đạt mới kết luận Phase 3 hoàn tất trên môi trường SQL/Edge.
