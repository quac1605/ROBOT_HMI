# Hiển thị ROS 2 `/map` trên MappingPage và NavigationPage

**Cập nhật 13/11/2026:** Navigation remote cần xác nhận bản đồ trong catalog và publish `/selected_map` trước khi hiện `/map`. Xem [quickstart](../../OPERATIONS_QUICKSTART.md), [hợp đồng](../../readme_ros.md#42a-chọn-bản-đồ-thực-cho-navigationpage), [số đo](../../OPTIMIZATION_BASELINE.md).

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

Kiểm chứng 16/11/2026: 7/7 ca Chromium `mappingRosRetention.spec.js`, 4/4 ca
`mappingStopFlow.spec.js`, 6/6 ca `navigationRobotMapSelection.spec.js` đạt;
test backend tuổi message/worker loss và guard chọn map, lint và build remote
đạt. Browser dùng mock và PNG fixture; chưa xác nhận trên robot thật. Không
cần migration database cho thay đổi này.

## Khởi chạy qua LAN trên máy này

Trong `backend/.env`, đặt:

```dotenv
NODE_ENV=development
APP_ORIGIN=https://10.1.10.32:5173
TRUST_LOOPBACK_PROXY=true
CAMERA_WHEP_BASE_URL=https://10.1.10.32:5173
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
HMI_LAN_IP='192.168.1.20' bash tools/run_hmi_lan.sh  # thay bằng IPv4 thật của máy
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
SQL và snapshot lịch sử chỉ còn phục vụ luồng mock/route/mission legacy, không
phải nguồn chọn bản đồ Navigation remote. Nút **×** cạnh map mở hộp xác nhận;
**Hủy** giữ file, **Đồng ý** xóa bộ file trong catalog phía backend theo quy tắc
ở [quickstart](../../OPERATIONS_QUICKSTART.md#xóa-bản-đồ-khỏi-thư-mục).

`finish_mapping` hiện vẫn lấy grid từ mock adapter tại
`backend/src/services/mappingService.js` và `backend/src/runtime.js`. Vì vậy bản đồ
lịch sử mới tạo bằng luồng này mang nguồn `mock`, không phải snapshot của `/map` ROS.
Không dùng kết quả lưu đó để đối chiếu độ chính xác của SLAM thật cho tới khi
đường lưu ROS được triển khai và kiểm thử. Worker `/map` hiện chỉ chuyển metadata
và PNG tới backend; nó chưa cung cấp mảng ô gốc cho luồng lưu.

Trước khi chuyển `finish_mapping` sang nguồn ROS cần chốt các điểm sau với nhóm
robot và định dạng map lưu. Đây là các quyết định triển khai, không thể suy ra từ
PNG live hoặc phép đo trên máy chưa có publisher:

| Hợp đồng cần chốt | Lý do và hướng kiểm chứng |
| --- | --- |
| Chọn nguồn lưu khi HMI chạy với ROS | Backend hiện chỉ có `ROBOT_ADAPTER=mock`; cần cấu hình nguồn lưu rõ ràng và trả lỗi khi `/map` không sẵn sàng, không âm thầm lưu lưới mock. Test phải kiểm `source: ros` của asset mới và giữ bản mock cho fixture kiểm thử. |
| Mốc chụp và độ mới của `/map` | Chốt snapshot nào thuộc phiên mapping và thời điểm sau STOP; publisher có thể còn hiện diện nhưng không phát lưới mới. Kiểm lần nhận, revision và trường hợp nguồn mất hoặc đổi revision trong lúc finish. |
| Kích thước và định dạng | Contract saved hiện tối đa 262.144 ô/2 MiB, trong khi viewer live nhận tối đa 12 triệu ô. Chọn nâng giới hạn kèm đo RAM/IPC/disk, hoặc từ chối map quá lớn bằng lỗi rõ ràng; không giảm độ phân giải âm thầm. |
| Metadata/YAML và điều kiện đứng yên | `FIXTURE_YAML` trong `mappingService.js` cố định resolution/origin; cần tạo từ geometry ROS hoặc thay định dạng export. Guard đứng yên hiện dùng mẫu vận tốc mô phỏng của mock adapter; cần nguồn đo vật lý hoặc xác nhận từ robot trước khi coi finish là an toàn trên robot thật. |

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

### Bài test tích hợp chủ động qua rosbridge

`backend/test/rosStatus.live.test.mjs` phát dữ liệu giả vào các topic riêng
`/hmi_ros_live_<pid>/odom` và `/hmi_ros_live_<pid>/cmd_vel`, rồi kiểm đường
`rosbridge → rosStatusService → robot.state`, gồm thay đổi giá trị, quá hạn và
phục hồi. Test này **có publish** trên namespace riêng nên tách khỏi các lệnh
chỉ đọc ở trên. Test không tạo full runtime, không advertise/publish `/cmd_in`
và không phát vào `/odom` hoặc `/cmd_vel` của robot:

```bash
cd backend
ROSBRIDGE_URL=ws://127.0.0.1:9090 npm run test:ros-live
```

Chạy sau khi rosbridge của môi trường kiểm thử đã mở. Test này chứng minh luồng
trạng thái qua ROS 2 và rosbridge bằng message kiểm thử; đối chiếu nguồn `/odom`
thật và `/map` thật vẫn cần các phép đo chỉ đọc phía trên.

Máy chạy audit ngày 2026-10-29 có ROS Jazzy nhưng ROS graph cục bộ chỉ thấy
`/parameter_events` và `/rosout`; chưa thấy publisher `/map` hoặc `/odom`.
`backend/.env` có `ROS_MAP_ENABLED=true` và `ROSBRIDGE_URL`, nhưng cấu hình đó
không chứng minh robot đang kết nối; cổng rosbridge loopback 9090 cũng chưa mở
khi kiểm tra. Do đó chưa có số đo ROS thực cho lần tối ưu này. Các lệnh chỉ đọc
cần chạy lại trong ROS domain của robot.
