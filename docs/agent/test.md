# Chạy lại Web Gateway Simulator trên DB test

Tài liệu này dành cho người thao tác `/simulator` và người kiểm kết quả của issue #34. Mọi ca dùng dữ liệu fixture trên SQL Server test. [Thiết kế và hợp đồng](../design/web-simulator.md) mô tả trạng thái workspace/operation; [hướng dẫn CLI](../../tools/README.md) dành cho luồng `sync --json` riêng.

## 1. Chuẩn bị môi trường

1. Tạo hoặc chọn DB test riêng. Trong `backend/.env`, đặt `HQ_ENV=test`, `HQ_SIMULATOR_ENABLED=true`, `HQ_SIMULATOR_EXPECT_DATABASE` bằng đúng tên DB test, `HQ_SIMULATOR_INGESTION_BASE_URL=http://127.0.0.1:8000` và `HQ_MONITORING_ENABLED=true`. Cấu hình `HQ_DATABASE_URL` cùng DB đó, migrate lên revision `e7c4b6a10d53`. Không chép key hay mật khẩu vào tài liệu/bằng chứng.
2. Chạy Backend một process tại `127.0.0.1:8000` và Frontend tại `127.0.0.1:5173` theo [README](../../README.md#chạy-local-trên-windows-powershell). Đăng nhập Admin, vào `/simulator` và xem `READY`, tên DB, revision, generation và worker `running`. Nếu worker chưa chạy, ca cảnh báo/TIMEOUT chưa thể kết luận.
3. Tạo Farm, Zone, Gateway, Node fixture tại các trang quản trị. Cấp key cho Gateway và giữ key trong bộ nhớ an toàn trong lúc thao tác. Ghép Node–Gateway bằng [SQL có guard](../development.md#mẫu-sql-có-guard-cho-provisioning-kỹ-thuật-nodegateway_id-g2-d04) trên DB test, rồi xác nhận hồ sơ trên web. Có thể giữ một Node chưa ghép và một Gateway phụ cho ca sai nguồn/key.
4. Tạo workspace ở Simulator cho Gateway fixture. Mỗi workspace giữ cố định Admin, Farm, Gateway và `HQ_DATASET_GENERATION`; đổi Gateway thì tạo workspace mới. Tăng `boot_id` hoặc `seq` cho từng bản mới. Khi chủ động kiểm duplicate, dùng chức năng **Tạo lại nguyên bản** để giữ identity và nội dung.

## 2. Thứ tự chạy và cách ghi kết quả

| Kịch bản | Thao tác chính | Kết quả cần đối chiếu |
| --- | --- | --- |
| Kết nối và nguồn | Key sai/khác Gateway/revoke, Node chưa ghép rồi ghép đúng | Phân biệt HTTP 401/403 với ACK2 `REJECTED/INVALID_SOURCE` và `STORED`; kiểm queue/lịch sử. |
| Quyền tiếp nhận | Tắt Node/Gateway, gửi bản mới; thử duplicate cũ; bật lại và retry | Bản mới `RETRY_LATER` giữ pending, bản cũ `ALREADY_EXISTS`, sau bật lại bản mới `STORED`. |
| Dữ liệu biên | Điền mẫu 0/lỗi, UNKNOWN, đến trễ và cùng giờ đo khác seq | Năm đại lượng đúng thứ tự, 0 khác null; bảng và biểu đồ giữ giờ và trạng thái gốc. |
| Ngưỡng | Cấu hình nhiệt độ 18–30 °C, gửi 18, 30, 17, 35, 25 °C | Worker quyết định LOW/HIGH/phục hồi; xem audit trên Cảnh báo, không suy từ HTTP 200. |
| Replay | Lưu mốc ở workspace; gửi mốc, mốc +2 giây rồi mốc +1 giây | `t_node` của ba bản giữ sau reload; worker replay episode theo giờ đo. |
| TIMEOUT | Cấu hình T, bắt đầu đồng hồ sau bản STORED, ngừng gửi; thử duplicate rồi bản mới | Worker mở TIMEOUT sau T và nhịp quét, duplicate không đóng, bản mới đóng. Đồng hồ chỉ hỗ trợ chờ. |
| CSV snapshot | Mở Báo cáo ở tab riêng, tạo report và xuất CSV; gửi thêm bản trong tab Simulator, xuất lại ở tab Báo cáo; tạo report mới | CSV của cùng snapshot giữ nguyên; snapshot mới tính bản mới nếu giờ đo trong khoảng. So 16 cột, năm dòng và số liệu web. |
| Archive/restore | Tắt nhận Node/Gateway; lưu trữ Zone rồi Farm; khôi phục Farm rồi Zone | `AREA_IN_USE` khi chưa tắt đủ; lịch sử còn, quyền nhận không tự bật; retry theo trạng thái hiện tại. |

Sau mỗi bước, xem HTTP status, `state` operation, ACK2 từng item và số pending/quarantine/released. Ghi `PASS`, `FAIL` hoặc `NOT_RUN` kèm quan sát cụ thể vào workspace. Khi gửi mất phản hồi hoặc trình duyệt báo lỗi mạng, tải lại workspace/operation rồi kiểm lịch sử trước khi gửi lại. Không lưu API key trong ghi chú. Liên kết đối chiếu mở tab mới; riêng ca CSV giữ tab Báo cáo **không tải lại** giữa hai lần xuất cùng snapshot.

## 3. Kiểm thử tự động và bằng chứng

Trong `backend/` chạy `uv run ruff check .` và `uv run pytest -q`. Trong `frontend/` chạy `npm test`, `npm run typecheck`, `npm run build`. Test SQL thật cần `HQ_RUN_SQL_TESTS=1`, `HQ_EXPECT_TEST_DATABASE` bằng đúng DB test và cấu hình test DB đang hoạt động; xem lệnh, guard và dọn fixture ở [tools/README.md](../../tools/README.md#4-chạy-tự-động-và-dọn-fixture). Dừng Backend/worker Edge đang dùng cùng DB trước smoke SQL.

Ghi riêng kết quả offline/giả lập, HTTP/SQL thật và Edge thật. Một ca chỉ PASS khi đã đối chiếu nguồn dữ liệu tương ứng. Sau thử nghiệm, thu hồi key fixture, kiểm queue còn pending/quarantine trước khi dọn workspace runtime và chỉ dọn đúng dữ liệu fixture của lượt chạy.
