# Kiểm chứng Gateway Simulator end-to-end

Đợt kiểm 26/11/2026 cho [issue #33](https://github.com/nhanhehehe/HQTCSDL/issues/33), từ `develop@3ed710d`. Môi trường Windows, SQL Server `HQTCSDL_test_nhan` ở Alembic head `e7c4b6a10d53`, Backend loopback với worker chạy thật và frontend production build trong Microsoft Edge. Chạy lại theo [hướng dẫn Simulator](../tools/README.md).

| Ca | HTTP và SQL Server thật | Bằng chứng Edge và phần còn mở |
| --- | --- | --- |
| E2E-01 · Hồ sơ và kết nối | Key sai, key sai Gateway, thu hồi và giới hạn hai key, source chưa ghép, ghép đúng Farm rồi có ACK2. | Đã tạo Farm, hai Zone, hai Node và Gateway. Khóa hiện lúc cấp và ẩn khi đóng. Simulator thử sai nguồn rồi ghi thành công sau khi ghép đúng hai Node. Kiểm quota và thu hồi ở lớp HTTP/SQL. |
| E2E-02 · ACK2 và queue | CLI giả lập mất ACK2 sau commit, reload cùng queue nhận `ALREADY_EXISTS`, giữ nguyên số hàng và mốc lưu mới. Batch xung đột + bản tốt chỉ release bản tốt. | Ca ACK2 không cần UI. ACK sai, `413`, `429` và lỗi retry dùng phản hồi giả lập. |
| E2E-03 · Quyền và vòng đời | Tắt Node/Gateway chặn bản mới, bản đã lưu vẫn ACK2 nếu nguồn và key hợp lệ. Archive/restore và retry phần pending đã chạy. | Đợt Edge trước đã smoke bật/tắt Node/Gateway. Chuỗi archive/restore của đợt này chạy qua HTTP/SQL. |
| E2E-04 · Dashboard, lịch sử, biểu đồ | Hai Node, năm đại lượng theo thứ tự, bản đến trễ/cùng giờ, số 0, lỗi và `UNKNOWN`; bảng và biểu đồ dùng chung snapshot. | Dashboard hiện đúng hai Node và năm đại lượng. Đã chuyển từ bảng sang biểu đồ, kiểm `UNKNOWN`, phân biệt điểm hợp lệ/lỗi và tải trang tiếp từ 10 lên 12 điểm. Ca đổi Farm khi response cũ đang treo có test frontend, chưa chủ động tạo trễ trên Edge. |
| E2E-05 · Ngưỡng, replay, ack | Giá trị đúng biên, LOW, HIGH, phục hồi, tắt ngưỡng, replay bản đến trễ và tra cứu ack đúng version. Kiểm `PROFILE_MISSING` và trường lỗi `422`. | Edge thấy HIGH vẫn mở sau xác nhận. Dùng proxy test thay phản hồi sau commit bằng `503`, Edge báo chưa xác nhận rồi đối soát đúng version. Chưa kiểm trực quan các trường hợp lineage split/merge hoặc lỗi form thiếu profile trong đợt Edge này. |
| E2E-06 · TIMEOUT | Worker mở TIMEOUT, bản trùng giữ cảnh báo mở, bản mới đóng cảnh báo. | Đã thấy TIMEOUT và 26 °C sau khi gửi lại. Chọn Node 2 vẫn thấy cảnh báo HIGH của Node 1 thuộc cùng Farm. |
| E2E-07 · Báo cáo, phiên và lỗi UI | CSV có BOM, 16 cột và năm dòng thống kê. Snapshot cũ giữ nguyên sau khi gửi thêm. Dashboard trả `401` sau logout. | Tạo báo cáo và xuất từ Edge, người dùng xác nhận lưu CSV. Proxy test tạo `503` để kiểm cache dưới nhãn chưa cập nhật và tự tải lại khi phục hồi. Đăng xuất ở tab thứ hai đưa tab Dashboard về màn hình đăng nhập. Chưa cắt mạng vật lý. |

## Kết quả kiểm tự động

Lệnh đã chạy từ `backend` gồm Ruff lint/format, pytest offline và `alembic heads`. Từ gốc repo chạy frontend test/build. Bộ SQL dùng `HQ_RUN_SQL_TESTS=1`, `HQ_EXPECT_TEST_DATABASE=HQTCSDL_test_nhan` và các file `test_sql_simulator_e2e.py`, `test_sql_g3.py`, `test_sql_g4_api.py`, `test_sql_g4_monitoring.py`, `test_sql_g4_replay.py`, `test_sql_g4_worker.py`.

- Backend offline: 169 đạt, 20 SQL opt-in bỏ qua. Có cảnh báo deprecation của Starlette TestClient.
- Frontend: 36 đạt, typecheck và production build đạt. Vite báo chunk biểu đồ trên 500 kB.
- SQL Server M3, lượt cuối: **14 đạt trong 93,40 giây**, gồm smoke HTTP/CLI/worker mới và 13 ca G3/G4. Smoke đối chiếu mọi trang lịch sử với tập điểm biểu đồ, từng thống kê CSV và dữ liệu/audit sau archive.
- Lượt chạy toàn bộ SQL trên M3 có sáu lỗi setup từ các fixture auth/M2, G1 và G2 cố định revision M2 hoặc PR-A. Lượt dành riêng cho M3 dùng smoke Simulator và các suite G3/G4. Giữ DB test ở revision M3.
- Một lượt chạy chồng với worker Edge gặp khóa worker và lỗi FK khi dọn fixture G3. Đã dừng các tiến trình fixture, dọn đúng fixture lỗi, sửa cleanup G3 để xóa checkpoint tham chiếu trước bản đo và giới hạn xóa phiên/tài khoản theo đúng lượt. Lượt SQL cuối đạt sau các sửa đổi này.
- Các tiến trình Backend/proxy dành cho smoke đã dừng và fixture của các lượt này đã được dọn. Các ca còn mở trong bảng trên giữ trạng thái chưa xác minh trên Edge.

## Theo dõi phát hành

- Bootstrap DB trống, fault DDL M3, SQL Server-side `KILL`, ma trận trình duyệt và benchmark NFR theo dõi riêng. FL-05 phần cứng và FL-14/NFR-03 sao lưu định kỳ thuộc đợt sau.
- Dòng tổng quan của [Chương 04](https://bengame2006.atlassian.net/wiki/spaces/HQTCSDL/pages/15368195) cần đối chiếu lại. G1 merge qua [PR #18](https://github.com/nhanhehehe/HQTCSDL/pull/18), G2 qua [PR #21](https://github.com/nhanhehehe/HQTCSDL/pull/21).
