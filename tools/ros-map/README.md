# Hiển thị ROS 2 `/map` trên MappingPage và NavigationPage

> Hướng dẫn cập nhật 23/11/2026: chỉ dùng dữ liệu ROS 2 thật. Cấu hình chạy:
> [quickstart](../../OPERATIONS_QUICKSTART.md); hợp đồng ROS:
> [readme_ros.md](../../readme_ros.md).

Ô trống (`occupancy=0`) dùng màu **#FFFFCC** ở cả Mapping và Navigation;
ô chưa biết (`-1`) giữ **#B0BEC5**, ô chiếm dụng (`100`) màu đen. Bảng màu nằm
trong [`occupancy_map_worker.py`](../../backend/src/ros/occupancy_map_worker.py)
và [`occupancyToRgba.js`](../../frontend/src/utils/occupancyToRgba.js).

`MAP_CATALOG_ROOT` là đường dẫn backend đọc, mặc định `/home/vistar/ket_qua_g3/ban_do`. Nếu khác máy cần mount/sync giữ tên thư mục. Từ 13/11/2026, `/selected_map` gửi tên bản đồ đúng như UI; `ROBOT_MAP_ROOT` không còn được dùng. Backend kiểm YAML/YML + P5 PGM đủ byte, không đọc filesystem từ frontend. Danh sách không cache, đọc tối đa 4 map đồng thời; resolve vẫn kiểm lại và hash toàn raster. Hash JS/Python dùng cùng ô + hình học, không phải ACK có ID từ robot. Source robot đối chiếu ngày 13/11 đã có subscriber `/selected_map` nhận tên thư mục bản đồ; cần kiểm chứng node đang chạy và dữ liệu thực tế.

SQL map history/route/mission vẫn giữ. Metadata poll 1 s khi visible; selection status poll 1 s lúc chờ và 5 s sau observed, focus refresh ngay. Hai QoS `/map` là chủ ý và được giữ. Vite dev/preview chưa phải deployment production hoàn chỉnh.

Backend dùng một node `rclpy` với hai subscription
`nav_msgs/msg/OccupancyGrid`: `RELIABLE`/`TRANSIENT_LOCAL` nhận map latched
do `map_server` đã phát, và `BEST_EFFORT`/`VOLATILE` nhận publisher chỉ phát
luồng live. Node đổi lưới mới sang PNG ở đúng độ phân giải gốc; thay đổi mỗi
timestamp mà không đổi ô bản đồ không tạo PNG mới. Backend giữ bản mới nhất
và vài revision gần đây để request metadata/PNG không bị lỗi khi map đổi giữa
hai request. Khi publisher biến mất, backend bỏ ảnh cache và chuyển về chờ;
MappingPage vẫn giữ bản PNG đã tải thành công trong bộ nhớ trình duyệt.
Frontend kiểm metadata mỗi giây, tự thử tải lại PNG nếu lỗi và dùng `Map2D`
để hiển thị, phóng to, thu nhỏ và kéo bản đồ.

**Cập nhật 16/11/2026 — MappingPage:** gián đoạn `/map` không tháo khung bản
đồ hoặc đặt lại pan/zoom. Sau 3 giây không nhận message ROS hợp lệ, cảnh báo
hiện bên dưới ảnh gần nhất; khi dữ liệu trở lại, cảnh báo tự hết. Bản đồ có
cùng revision vẫn tính là một lần nhận mới. API metadata trả `receivedAgeMs`
tính từ lần nhận hợp lệ của worker; polling HTTP hoặc thay đổi timestamp ảnh
không được dùng làm bằng chứng ROS còn phát.

Ảnh thay thế được tải và giải mã trước khi đưa lên màn hình. Mỗi lúc chỉ tải
một PNG và giữ ứng viên mới nhất trong hàng đợi; request treo quá 10 giây
bị hủy để có thể thử lại. Mất nguồn, lỗi tải ảnh hoặc
hai lượt poll metadata/trạng thái phiên trả revision lệch nhau đều giữ ảnh
đã được chấp nhận của cùng phiên. Lần đầu chưa có ảnh vẫn hiện khung chờ.
Dừng, đổi phiên, chuyển sang saved view, mất hiệu lực phiên do rosbridge gián
đoạn hoặc rời trang sẽ bỏ cache và hủy tải đang chờ. Ảnh giữ lại chỉ phục vụ
hiển thị; pose bị ẩn khi map cũ hoặc đang chờ revision thay thế, guard điều
khiển và điều kiện chọn map Navigation vẫn dùng dữ liệu hiện tại. Cần restart
backend và tải lại frontend để dùng đủ metadata tuổi dữ liệu và giao diện mới.

Các kết quả browser/fixture ngày 16/11/2026 là lịch sử, không phải nghiệm
thu trên robot. Quy trình test hiện hành dùng `/map` và `/odom` thật ở cuối
tài liệu. Không cần migration mới cho thay đổi màu bản đồ.

## Khởi chạy qua LAN trên máy này

Trong `backend/.env`, đặt:

```dotenv
NODE_ENV=development
APP_ORIGIN=https://10.1.10.32:5173
TRUST_LOOPBACK_PROXY=true
CAMERA_WHEP_BASE_URL=https://10.1.10.32:5173
ROBOT_ADAPTER=ros
CAMERA_MEDIA_MODE=ros
ROSBRIDGE_URL=ws://127.0.0.1:9090
ROS_MAP_ENABLED=true
ROS_MAP_SETUP=/opt/ros/jazzy/setup.bash
```

`APP_ORIGIN` phải khớp chính xác giao thức và host trong trình duyệt. Ví dụ cấu hình này
dùng IP `10.1.10.32`; thay bằng IP thực của máy và chứng chỉ phát triển chứa IP đó trong SAN. Backend
chỉ nghe trên `127.0.0.1:3001`; Vite HTTPS nghe trên IP LAN rồi chuyển tiếp
API/WebSocket vào backend qua loopback.

Khi xem camera, Vite cũng chuyển tiếp các yêu cầu WHEP `/front/whep` và
`/rear/whep` tới MediaMTX bằng TLS có xác minh chứng chỉ. Trình duyệt chỉ cần
tin cậy Origin `5173`; luồng WebRTC vẫn cần UDP `8189` tới IP LAN. Nếu máy khác
báo `CAMERA_ICE_FAILED`, hãy kiểm tra cổng UDP này.

Từ thư mục `ROBOT_HMI`, chạy một lệnh cho backend và frontend:

```bash
HMI_LAN_IP='10.1.10.32' bash tools/run_hmi_lan.sh  # thay bằng IPv4 thật của máy
```

Script này đã chạy **cả backend trên cổng 3001** và frontend trên cổng 5173.
Giữ terminal đó mở; không chạy thêm
`node --env-file=backend/.env backend/src/server.js` trong terminal khác. Nếu
chạy backend thứ hai, cổng 3001 đang bận và sẽ báo `BACKEND_START_FAILED`.

Trên **cả máy Ubuntu và máy khác cùng LAN**, mở cùng một URL:

`https://10.1.10.32:5173/mapping`

Chứng chỉ HTTPS hiện tại là chứng chỉ tự ký cho môi trường phát triển. Mỗi
trình duyệt/thiết bị cần tự xem và tin cậy chứng chỉ này; đừng tắt kiểm tra
chứng chỉ. Codex in-app browser có thể từ chối chứng chỉ tự ký hoàn toàn;
hãy mở URL LAN bằng Firefox/Chrome của chính máy và tin cậy chứng chỉ sau khi
kiểm tra dấu vân tay bằng
`openssl x509 -in tools/ros-camera/.local/lan-10.1.10.32.crt -noout -fingerprint -sha256`.
Nếu máy khác không kết nối được, kiểm tra `sudo ufw status verbose`. Nếu UFW
đang chặn TCP 5173, chỉ mở cổng trên Wi-Fi và mạng nội bộ này:

```bash
sudo ufw allow in on wlo1 from 10.1.0.0/16 to 10.1.10.32 port 5173 proto tcp
```

Nếu IP máy thay đổi, tạo chứng chỉ SAN mới bằng
`tools/ros-camera/create_lan_dev_cert.sh <IP>` rồi chạy script với
`HMI_LAN_IP=<IP>` và cập nhật `backend/.env` cho IP tương ứng.

Sau khi đăng nhập ở chế độ frontend `remote`, MappingPage hiển thị live ROS
`/map`; nếu topic chưa có, màn hình chờ hoặc báo lỗi. NavigationPage tải danh
sách YAML/PGM từ `MAP_CATALOG_ROOT` qua backend. Người dùng chọn bản đồ, bấm
**Xác nhận chọn bản đồ**, rồi backend publish tên hiển thị qua `/selected_map`.
Navigation chỉ mở lưới sau khi nhận `/map` mới khớp bản đồ đã chọn và `/odom`
mới. Chip nguồn cho biết kích thước và độ phân giải. Lưới `/map` đi qua worker
`rclpy`; `/selected_map`, `/odom` và TF đi qua kết nối rosbridge chung. Nút
**Chọn điểm hiện tại** gửi AUTO qua `/cmd_in` ngay sau khi lựa chọn đã gửi, kể
cả lúc còn chờ `/odom`; việc đặt pose/đích trên lưới cần dữ liệu mới. Danh sách
SQL lịch sử được giữ nguyên; không phải nguồn chọn bản đồ Navigation. Nút **×** cạnh map mở hộp xác nhận;
**Hủy** giữ file, **Đồng ý** xóa bộ file trong catalog phía backend theo quy tắc
ở [quickstart](../../OPERATIONS_QUICKSTART.md#xóa-bản-đồ-khỏi-thư-mục).

`finish_mapping`, grid/activation SQL và route/mission legacy chưa có tích
hợp ROS tương ứng nên trả `501 ROS_OPERATION_NOT_SUPPORTED`. Dừng Mapping
đóng phiên HMI và gửi STOP; không xác nhận robot đã dừng/lưu map. Chờ robot
ghi YAML/PGM thật rồi làm mới catalog. Worker `/map` phục vụ hiển thị PNG,
không tự lưu snapshot SQL hoặc tạo dữ liệu thay thế khi mất ROS.

## Dữ liệu và kiểm tra

```bash
source /opt/ros/jazzy/setup.bash
ros2 topic info /map -v
```

Khi backend chạy, `robot_hmi_map_raster` phải có hai subscription. Ảnh bản đồ
chỉ xuất hiện khi có publisher `/map` cùng ROS domain; nếu không, web hiển thị
trạng thái chờ. Không cần khởi động lại HMI khi publisher bắt đầu phát.

`/map` gồm `header.frame_id`, dấu thời gian, `info.resolution`, `width`,
`height`, `origin` (vị trí và quaternion), và mảng `data` theo hàng. Ô `-1` là
chưa biết, `0` là trống, `100` là vật cản; các giá trị giữa 0–100 được tô xám.
Ảnh PNG đảo trục hàng ROS để hướng bản đồ trong SVG đúng với tọa độ thế giới.

Backend cung cấp `GET /api/ros-map` (trạng thái, hình học, số ô theo loại) và
`GET /api/ros-map/image?revision=...` (PNG). Hai endpoint yêu cầu phiên đăng
nhập HMI. Robot chỉ hiện đè lên map khi pose đã ở cùng `frame_id`; nếu pose ở
`odom` còn bản đồ ở `map`, cần transform TF `map → odom` trước khi vẽ robot như
RViz. Lớp bản đồ tự nó không cần TF.

## Kiểm chứng và đo trên máy ROS

Các lệnh sau chỉ đọc ROS graph và topic. Chạy trên máy có cùng `ROS_DOMAIN_ID`,
RMW và mạng DDS với robot; không phát lệnh điều khiển hoặc ghi lên topic robot.
Ghi lại thời điểm đo, ROS domain, tên publisher, QoS và kết quả để so với HMI.

```bash
source /opt/ros/jazzy/setup.bash
ros2 topic list --no-daemon
ros2 topic info /map -v
ros2 topic info /odom -v
```

Kiểm tra `nav_msgs/msg/OccupancyGrid` trên `/map` và
`nav_msgs/msg/Odometry` trên `/odom`. Worker đăng ký `/map` bằng hai QoS:
`RELIABLE`/`TRANSIENT_LOCAL` và `BEST_EFFORT`/`VOLATILE`. Nếu publisher chỉ phát
map đã lưu kiểu transient local, dùng lựa chọn durability tương ứng khi đọc một
message; với publisher volatile, đổi thành `--qos-durability volatile`:

```bash
ros2 topic echo /map --once --qos-durability transient_local --field header
ros2 topic echo /map --once --qos-durability transient_local --field info
ros2 topic echo /odom --once --field header
ros2 topic echo /odom --once --field pose.pose
ros2 topic hz /odom
ros2 topic hz /map
```

Ngắt hai lệnh `hz` bằng `Ctrl+C` sau khoảng 30 giây. Map latched đứng yên có
thể chỉ phát một mẫu, nên thiếu số Hz liên tục không tự chứng minh mất nguồn.
Ghi `frame_id`, dấu thời gian, `width`, `height`, `resolution`, `origin` và số mẫu
trong 30 giây. Kiểm tra TF bằng `ros2 run tf2_ros tf2_echo map odom` sau khi thay
`map`/`odom` bằng frame thực tế từ hai message; ngắt bằng `Ctrl+C` sau khi thấy
transform. Thiếu TF thì HMI vẫn hiển thị tọa độ `/odom` dạng số nhưng không vẽ
marker trên `/map`.

Trên HMI `remote`, mở DevTools Network và WebSocket khi đang xem live:

| Kiểm tra | Kết quả cần đối chiếu |
| --- | --- |
| `GET /api/ros-map` | `status=ready`, `topic=/map`; geometry khớp `info` và `header.frame_id` đã đọc từ ROS. Nếu nguồn chưa có, trạng thái chờ/lỗi và không có lưới mock. |
| `GET /api/ros-map/image?revision=...` | PNG cùng revision với metadata; tải lại khi revision đổi. Đối chiếu kích thước ảnh với `width × height`. |
| WebSocket `/ws`, `robot.state` | `pose.frameId`, X/Y và yaw khớp mẫu `/odom` khi robot đứng yên; `mapPose` chỉ có khi TF hợp lệ. Backend publish khoảng 10 Hz, rosbridge giới hạn `/odom` tối đa 20 Hz. |
| Request trong 30 giây | Đếm GET metadata/PNG khi live, khi tab ẩn, khi xem saved map, rồi khi quay lại live. Tab ẩn và saved view không poll metadata; quay lại live refresh ngay. |

Đo latency từ `header.stamp` tới HMI chỉ khi đồng hồ ROS và máy HMI đã đồng bộ.
Revision `/map` chỉ đổi khi ô bản đồ hoặc geometry/map load time đổi, nên một
message có stamp mới nhưng cùng revision không tạo PNG mới. Ghi riêng độ trễ
`/odom`→`robot.state`, thời gian GET metadata và PNG, tốc độ bản đồ thay đổi,
kích thước PNG, bộ nhớ/CPU worker khi SLAM chạy. So sánh nhiều lần trong cùng
điều kiện; một lượt đo không đủ kết luận về hiệu năng.

### Bài test tích hợp chỉ đọc nguồn robot

`backend/test/rosStatus.live.test.mjs` nhận `/odom` có stamp tăng và vận tốc
đo, rồi kiểm `/map` qua worker rclpy cùng PNG và palette #FFFFCC. Test chỉ
subscribe; không tạo topic, không publish dữ liệu/lệnh và không mở full runtime.
Từ repo root, Node theo `.nvmrc`, rosbridge đang chạy và cùng ROS domain:

```bash
source /opt/ros/jazzy/setup.bash
ROSBRIDGE_URL=ws://127.0.0.1:9090 npm run test:ros-live --prefix backend
```

Không có dữ liệu thật thì test báo lỗi/chưa kiểm chứng, không dùng fixture
thay thế. Kiểm API đã đăng nhập theo [hướng dẫn test](../../docs/test/README.md).
Test chỉ đọc không chứng minh robot thực thi SLAM, dừng, lưu map hoặc tới đích.
