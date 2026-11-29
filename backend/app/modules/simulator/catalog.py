"""Stable scenario and step IDs stored in each workspace's manual checks."""

PAIRING_GUIDE = (
    "https://github.com/nhanhehehe/HQTCSDL/blob/develop/docs/development.md"
    "#mẫu-sql-có-guard-cho-provisioning-kỹ-thuật-nodegateway_id-g2-d04"
)

SCENARIOS = [
    {
        "id": "source",
        "title": "Kết nối và nguồn",
        "preparation": "Tạo Farm/Zone/Gateway/Node và cấp key trên các màn hình hiện có. "
        "Ghép Node–Gateway bằng mẫu SQL có guard trên DB test trước ca nguồn hợp lệ.",
        "steps": [
            {
                "id": "invalid_key",
                "title": "Key sai, khác Gateway và đã thu hồi",
                "action": "Gửi cùng bản pending lần lượt bằng key sai, key của Gateway khác, "
                "rồi key đã thu hồi. Sau mỗi lượt, tải lại queue trước khi tiếp tục.",
                "expected": "HTTP 401 hoặc 403 là lỗi cấp request. Bản vẫn pending; "
                "không có ACK2 item được xác minh.",
                "links": [{"label": "Thiết bị & Khóa", "href": "/devices"}],
            },
            {
                "id": "unpaired",
                "title": "Node chưa ghép hoặc sai nguồn",
                "action": "Bật chế độ Node nâng cao, nhập mã chưa ghép hoặc thuộc Gateway khác, "
                "thêm bản rồi gửi bằng key hợp lệ.",
                "expected": "ACK2 REJECTED/INVALID_SOURCE; entry được cách ly. "
                "HTTP 200 riêng lẻ chưa chứng minh ca đạt.",
                "links": [
                    {"label": "Thiết bị & Khóa", "href": "/devices"},
                    {"label": "Mẫu SQL ghép Node", "href": PAIRING_GUIDE},
                ],
            },
            {
                "id": "paired",
                "title": "Nguồn đã ghép đúng",
                "action": "Ghép Node với Gateway đang chọn, tạo bản mới đủ năm đại lượng "
                "và gửi bằng key của Gateway đó.",
                "expected": "ACK2 STORED và release đúng item; Dashboard và lịch sử "
                "có bản mới cùng identity.",
                "links": [
                    {"label": "Dashboard", "href": "/dashboard"},
                    {"label": "Dữ liệu đo", "href": "/measurements"},
                ],
            },
        ],
    },
    {
        "id": "receiving",
        "title": "Quyền tiếp nhận Node/Gateway",
        "preparation": "Node đã ghép; có một bản STORED cũ và quyền thao tác Thiết bị & Khóa.",
        "steps": [
            {
                "id": "disabled",
                "title": "Tắt nhận và gửi bản mới",
                "action": "Tắt quyền tiếp nhận Node, sau đó Gateway, trên trang Thiết bị. "
                "Tạo bản mới và gửi khi mỗi thiết bị đang tắt.",
                "expected": "ACK2 RETRY_LATER/RECEIVING_DISABLED; entry giữ pending. "
                "Không nhầm với HTTP 503 hoặc lỗi key.",
                "links": [{"label": "Thiết bị & Khóa", "href": "/devices"}],
            },
            {
                "id": "duplicate",
                "title": "Bản cũ khi thiết bị tắt",
                "action": "Tạo lại nguyên bản đã STORED từ lịch sử workspace "
                "và gửi khi thiết bị còn tắt.",
                "expected": "ACK2 ALREADY_EXISTS cho bản đã lưu, không tạo bản đo mới.",
                "links": [{"label": "Dữ liệu đo", "href": "/measurements"}],
            },
            {
                "id": "reenabled",
                "title": "Bật lại và retry",
                "action": "Bật lại Node/Gateway, rồi chủ động gửi lại đúng entry pending.",
                "expected": "ACK2 STORED cho bản mới, pending giảm; lịch sử có bản mới.",
                "links": [
                    {"label": "Thiết bị & Khóa", "href": "/devices"},
                    {"label": "Dữ liệu đo", "href": "/measurements"},
                ],
            },
        ],
    },
    {
        "id": "values",
        "title": "Dữ liệu biên và thời gian đo",
        "preparation": "Node đã ghép và key hợp lệ. Dùng boot/seq khác nhau cho các bản mới; "
        "giữ nguyên bản khi retry.",
        "steps": [
            {
                "id": "zero_error",
                "title": "Số 0 và lỗi cảm biến",
                "action": "Điền mẫu 0/lỗi, kiểm nhiệt độ bằng 0; light READ_ERROR và "
                "soilMoisture INVALID_VALUE có value=null. Thêm và gửi.",
                "expected": "ACK2 STORED; lịch sử còn số 0 và hai trạng thái lỗi. "
                "Biểu đồ không nối điểm qua giá trị lỗi.",
                "preset": "zero-error",
                "links": [{"label": "Bảng và biểu đồ", "href": "/measurements"}],
            },
            {
                "id": "unknown",
                "title": "Không có giờ Node",
                "action": "Điền mẫu UNKNOWN, kiểm t_node=null rồi thêm và gửi.",
                "expected": "ACK2 STORED; bản ở nhóm không có giờ đo, giờ Gateway nhận giữ nguyên.",
                "preset": "unknown",
                "links": [{"label": "Dữ liệu đo", "href": "/measurements"}],
            },
            {
                "id": "late",
                "title": "Bản đến trễ",
                "action": "Điền mẫu giờ Node sớm hơn giờ Gateway nhận 30 giây, "
                "ghi nhớ mốc rồi thêm và gửi.",
                "expected": "Lịch sử sắp theo giờ đo; t_node và recv_time gốc không bị sửa.",
                "preset": "late",
                "links": [{"label": "Dữ liệu đo", "href": "/measurements"}],
            },
            {
                "id": "same_time",
                "title": "Cùng giờ đo, khác identity",
                "action": "Giữ giờ Node của bản trước, tăng seq rồi gửi một bản khác.",
                "expected": "Hai identity được lưu; bảng và biểu đồ dùng cùng tập bản đo.",
                "links": [{"label": "Bảng và biểu đồ", "href": "/measurements"}],
            },
        ],
    },
    {
        "id": "threshold",
        "title": "Ngưỡng nhiệt độ 18–30 °C",
        "preparation": "Ở Giám sát & Ngưỡng, cấu hình Node đã ghép với LOW=18 °C, "
        "HIGH=30 °C; worker phải ở trạng thái running.",
        "steps": [
            {
                "id": "lower_edge",
                "title": "Biên thấp 18 °C",
                "action": "Điền 18 °C, tăng seq, thêm và gửi; đợi worker đối soát.",
                "expected": "ACK2 STORED; 18 °C nằm trong dải, không mở LOW.",
                "preset": "temperature:18",
                "links": [
                    {"label": "Giám sát", "href": "/monitoring"},
                    {"label": "Cảnh báo", "href": "/alerts"},
                ],
            },
            {
                "id": "upper_edge",
                "title": "Biên cao 30 °C",
                "action": "Điền 30 °C, tăng seq, thêm và gửi; đợi worker đối soát.",
                "expected": "ACK2 STORED; 30 °C nằm trong dải, không mở HIGH.",
                "preset": "temperature:30",
                "links": [{"label": "Cảnh báo", "href": "/alerts"}],
            },
            {
                "id": "low",
                "title": "LOW tại 17 °C",
                "action": "Điền 17 °C, tăng seq, thêm và gửi; đợi worker đối soát.",
                "expected": "Worker mở LOW cho Node; ACK2 chỉ xác nhận lưu bản.",
                "preset": "temperature:17",
                "links": [{"label": "Cảnh báo", "href": "/alerts"}],
            },
            {
                "id": "high",
                "title": "HIGH tại 35 °C",
                "action": "Điền 35 °C, tăng seq, thêm và gửi; đợi worker đối soát.",
                "expected": "Worker mở HIGH, trạng thái được đối chiếu trên trang Cảnh báo.",
                "preset": "temperature:35",
                "links": [
                    {"label": "Cảnh báo", "href": "/alerts"},
                    {"label": "Dashboard", "href": "/dashboard"},
                ],
            },
            {
                "id": "recovery",
                "title": "Phục hồi tại 25 °C",
                "action": "Điền 25 °C, tăng seq, thêm và gửi; đợi worker đối soát.",
                "expected": "Worker đóng cảnh báo ngưỡng khi giá trị trở lại trong dải.",
                "preset": "temperature:25",
                "links": [{"label": "Cảnh báo", "href": "/alerts"}],
            },
        ],
    },
    {
        "id": "replay",
        "title": "Replay bản đến trễ",
        "preparation": "Cấu hình ngưỡng trước. Lưu mốc replay trong workspace rồi "
        "gửi các bản theo thứ tự bước; giữ nguyên boot/seq và giờ đã lưu khi retry.",
        "steps": [
            {
                "id": "first",
                "title": "Bản đầu ở mốc đã lưu",
                "action": "Bấm Lưu mốc replay. Điền mẫu đầu và gửi với seq mới.",
                "expected": "Mốc giờ có trong workspace, bản đầu STORED; lịch sử giữ t_node.",
                "preset": "replay:first",
                "links": [{"label": "Dữ liệu đo", "href": "/measurements"}],
            },
            {
                "id": "later",
                "title": "Bản sau ở mốc +2 giây",
                "action": "Điền mẫu sau, tăng seq rồi gửi; chờ worker xử lý.",
                "expected": "Worker đối soát theo thứ tự giờ đo, không theo thứ tự bấm gửi.",
                "preset": "replay:later",
                "links": [{"label": "Cảnh báo", "href": "/alerts"}],
            },
            {
                "id": "late",
                "title": "Bản muộn nằm giữa hai mốc",
                "action": "Điền mẫu mốc +1 giây, tăng seq và gửi sau hai bản trước.",
                "expected": "ACK2 STORED; audit/episode được worker replay theo giờ đo. "
                "Không kết luận replay chỉ từ HTTP 200.",
                "preset": "replay:late",
                "links": [
                    {"label": "Cảnh báo", "href": "/alerts"},
                    {"label": "Dữ liệu đo", "href": "/measurements"},
                ],
            },
        ],
    },
    {
        "id": "timeout",
        "title": "TIMEOUT và bản mới",
        "preparation": "Cấu hình T cho Node đã có profile thời gian, worker running. "
        "Bấm bắt đầu đồng hồ sau bản STORED mới nhất; dừng gửi đủ T.",
        "steps": [
            {
                "id": "wait",
                "title": "Dừng gửi đủ T",
                "action": "Đặt T theo Giám sát, bắt đầu đồng hồ rồi "
                "chờ đủ thời gian và nhịp worker.",
                "expected": "Worker mở TIMEOUT trên trang Cảnh báo; đồng hồ chỉ hỗ trợ quan sát.",
                "links": [
                    {"label": "Giám sát", "href": "/monitoring"},
                    {"label": "Cảnh báo", "href": "/alerts"},
                ],
            },
            {
                "id": "duplicate",
                "title": "Gửi lại bản đã lưu",
                "action": "Tạo lại nguyên bản STORED, gửi khi TIMEOUT đang mở.",
                "expected": "ACK2 ALREADY_EXISTS; TIMEOUT vẫn mở vì không có bản mới.",
                "links": [{"label": "Cảnh báo", "href": "/alerts"}],
            },
            {
                "id": "new_record",
                "title": "Gửi bản mới để phục hồi",
                "action": "Tăng seq, đặt giờ hiện tại, gửi bản mới rồi đợi worker.",
                "expected": "ACK2 STORED; worker đóng TIMEOUT và Dashboard cập nhật.",
                "links": [
                    {"label": "Cảnh báo", "href": "/alerts"},
                    {"label": "Dashboard", "href": "/dashboard"},
                ],
            },
        ],
    },
]

STEP_IDS = {(scenario["id"], step["id"]) for scenario in SCENARIOS for step in scenario["steps"]}
