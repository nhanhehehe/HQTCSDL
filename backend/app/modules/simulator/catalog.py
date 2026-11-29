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
]

STEP_IDS = {(scenario["id"], step["id"]) for scenario in SCENARIOS for step in scenario["steps"]}
