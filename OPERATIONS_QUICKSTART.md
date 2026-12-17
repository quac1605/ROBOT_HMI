# Chạy và kiểm tra ROBOT_HMI — cập nhật 17/12/2026

Trang **Lấy hàng tự động** ở `/package` cần migration 004. Xem
[thao tác và checklist nghiệm thu](HUONG_DAN_KHOI_DONG_WEB_APPLICATION_CHO_NGUOI_MOI.md#74-lấy-hàng-tự-động).

Nâng hạ: backend advertise `/lift` kiểu `std_msgs/msg/String` trên rosbridge
hiện có. Đăng nhập rồi bấm Lên/Xuống gửi `data: UP`/`data: DOWN` một lần.
Nâng hạ độc lập với manual, joystick, camera và `/odom`; không cần lease lái.
Sau cập nhật, khởi động lại backend và tải lại frontend (build lại nếu triển
khai production). Không cần migration, cổng, biến môi trường hay message ROS
mới. Cách kiểm và giới hạn không có STOP/ACK nâng hạ ở
[mục 7.3 hướng dẫn khởi động](HUONG_DAN_KHOI_DONG_WEB_APPLICATION_CHO_NGUOI_MOI.md#73-hai-nút-lênxuống-và-topic-lift).

Để mở toàn bộ web LAN, camera, rosbridge và gateway bằng một terminal sau khi
hoàn tất cài đặt, chạy `HMI_LAN_IP=<IP_LAN> bash tools/run_hmi_stack.sh` từ
root repository. Script không chạy listener SLAM trên robot; xem
[hướng dẫn khởi động mục 5](HUONG_DAN_KHOI_DONG_WEB_APPLICATION_CHO_NGUOI_MOI.md#5-khởi-động-toàn-bộ-web-bằng-một-terminal).

Hướng dẫn này mô tả source hiện tại sau đợt rà soát 11–13/11. Cài hệ điều hành/ROS/PostgreSQL trên máy mới theo [hướng dẫn cài đặt](HUONG_DAN_CAI_DAT_MAY_TIN_MOI.md); camera/LAN chi tiết theo [hướng dẫn khởi động](HUONG_DAN_KHOI_DONG_WEB_APPLICATION_CHO_NGUOI_MOI.md). Không cần migration mới cho thay đổi chọn/xóa bản đồ. Giữ dữ liệu DB, `DATA_DIR`, file YAML/PGM/rtabmap.db và cấu hình riêng của máy khi chuyển máy.

## 1. Chọn đúng Node và cài package

Chạy từ checkout đã chọn để triển khai. Ví dụ máy hiện tại:

```bash
cd /home/vistar/projects/ROBOT_HMI
export NVM_DIR="$HOME/.nvm"
source "$NVM_DIR/nvm.sh"
nvm install
nvm use
node --version
npm --version
npm ci --prefix packages/contracts
npm ci --prefix packages/control-domain
npm ci --prefix backend
npm ci --prefix frontend
```

`.nvmrc` là `22.23.3`; số đo đợt này dùng npm `10.9.9`. Nếu chưa có nvm, xem mục cài Node trong hướng dẫn máy mới. Không chạy `npm ci` ở root: root không phải package/workspace. Giữ cấu trúc `backend`, `frontend`, `packages` vì dependency `file:` là symlink. `simplify-js` đã bỏ; các package khác giữ phiên bản khóa hiện tại. Xem [inventory](DEPENDENCY_AUDIT.md).

## 2. Chỉ chạy với robot ROS 2

Frontend chỉ hỗ trợ `remote` (mặc định). Backend chỉ hỗ trợ
`ROBOT_ADAPTER=ros`, `CAMERA_MEDIA_MODE=ros`, `ROS_MAP_ENABLED=true`.
Không cần video demo và không có tài khoản demo. Dữ liệu thiếu/mất kết nối
được hiển thị là chưa có; vận tốc đo bị thiếu là `null`, không phải zero.
Vận tốc hiển thị lấy từ `/odom.twist.twist`, hết hạn sau 1500 ms; observation
cho control cần mẫu nhận dưới 200 ms và header stamp ROS dương/tăng.
Ô trống bản đồ (`0`) màu **#FFFFCC**, ô chưa biết (`-1`) vẫn **#B0BEC5**.

## 3. Remote: backend, ROS và frontend

Tạo `backend/.env` từ `.env.example` nếu chưa có. Giữ cấu hình riêng của máy cho `DATABASE_URL`, `SESSION_SECRET`, `DATA_DIR`. Chuẩn bị PostgreSQL, chạy migration `001`–`004` và tạo admin nếu chưa có theo mục 3.3 của hướng dẫn khởi động. Tài khoản remote nằm trong bảng `users`, không có mật khẩu mặc định.

Các biến không bí mật cần đối chiếu:

```dotenv
NODE_ENV=development
HOST=127.0.0.1
PORT=3001
APP_ORIGIN=http://127.0.0.1:5173
ROBOT_ADAPTER=ros
CAMERA_MEDIA_MODE=ros
CAMERA_WHEP_BASE_URL=https://127.0.0.1:8889
ROSBRIDGE_URL=ws://127.0.0.1:9090
ROS_MAP_ENABLED=true
ROS_MAP_SETUP=/opt/ros/jazzy/setup.bash
MAP_CATALOG_ROOT=/home/vistar/ket_qua_g3/ban_do
```

Backend nhận pose và vận tốc đo từ `/odom`, TF và cử chỉ qua rosbridge;
`/map` được worker rclpy chuyển thành PNG. Camera nhận ROS qua MediaMTX/WHEP.
Các lệnh vẫn đi qua `/cmd_in`, `/map_name`, `/selected_map`. Kết nối/nối lại
rosbridge gửi STOP như giao thức hiện tại.

| Process | Terminal/lệnh từ repo root | Trách nhiệm |
| --- | --- | --- |
| Node robot | `cd /home/vistar/goi_nhom_dien_tu` rồi `python3 run_on_command.py --source /home/vistar/projects/ROBOT_HMI/ros2_ws/install/setup.bash --khong-hien` | Nhận SLAM/STOP/AUTO; lưu bản đồ trên robot. Đây là repo ngoài HMI. |
| Rosbridge | `bash tools/run_rosbridge.sh` | Một server cho mọi command/status; cần build `robot_hmi_msgs` trước. |
| Backend | `node --env-file=backend/.env backend/src/server.js` | Auth/DB, API/WS, rosbridge; tự mở worker `/map`. |
| Frontend | `cd frontend` rồi `VITE_ROBOT_CLIENT=remote npm run dev -- --host 127.0.0.1 --port 5173 --strictPort` | Browser qua cùng origin; proxy API/WS. |

Các terminal ROS phải có cùng `ROS_DOMAIN_ID`, RMW/DDS và overlay. Build message một lần bằng `source /opt/ros/jazzy/setup.bash`, `cd ros2_ws`, `colcon build --packages-select robot_hmi_msgs`, rồi source `install/setup.bash`. Không mở rosbridge riêng cho từng topic. Không cần chạy `occupancy_map_worker.py` bằng tay khi backend đã mở nó.

Với camera thật, thêm publisher `/image_front`, `/image_rear`, gateway `python3 -u tools/ros-camera/ros_camera_gateway.py` trong môi trường ROS và MediaMTX `bash tools/ros-camera/run_mediamtx.sh`. Dùng HTTPS như [camera README](tools/ros-camera/README.md). `HMI_LAN_IP=<IPv4 thật của máy>` và `bash tools/run_hmi_lan.sh` thay thế cả terminal backend/frontend; không chạy hai backend cùng cổng. Script kiểm Node đúng `.nvmrc`. Đây là công cụ dev LAN. `vite preview` để kiểm build; triển khai lâu dài còn cần reverse proxy TLS, giám sát process, khởi động lại, logs/backup DB và cấu hình WHEP/ICE phù hợp.

Camera cập nhật 18/11/2026 (phương án C + D): node nguồn ở
`/home/vistar/projects/ros2_ws/src/camera` phát cả `/image_front`, `/image_rear`
ở 640×360 BGR8, mặc định **15 FPS**. Gateway dùng **Intel VA-API H.264**
15 FPS/700 kbit/s mỗi camera; không fallback sang encoder CPU. Máy hiện tại
đã có runtime GStreamer riêng trong `tools/ros-camera/.local/h264-runtime`.
Máy mới chạy `bash tools/ros-camera/install_h264_runtime.sh`, sau đó
`python3 tools/ros-camera/hardware_h264.py` để kiểm tra GPU/plugin.
Rebuild/restart node camera và restart đồng thời gateway/MediaMTX khi chuyển
từ VP8. Test dữ liệu thật bằng `verify_camera_live.py` theo
[camera README](tools/ros-camera/README.md).

## 4. Lưu và chọn bản đồ

**MappingPage, cập nhật 16/11/2026:** khi `/map` gián đoạn, giữ ảnh đã tải gần
nhất cùng mức zoom/pan. Sau 3 giây không có message hợp lệ, hiện cảnh báo bên
dưới ảnh; khi nhận lại dữ liệu, cảnh báo tự hết. PNG mới chỉ thay ảnh cũ sau
khi tải/giải mã thành công. Cache thuộc từng phiên, được bỏ khi Dừng/đổi phiên
hoặc rời trang; lúc chưa nhận bản đồ đầu tiên vẫn hiện trạng thái chờ. Đây là
thay đổi hiển thị Mapping; các kiểm tra điều khiển và chọn map Navigation vẫn
giữ nguyên. Khởi động lại backend và tải lại frontend sau khi cập nhật source.

```mermaid
flowchart LR
  Stop[Dừng Mapping] --> Cmd[cmd_in STOP]
  Cmd --> Save[Robot lưu YAML + PGM + rtabmap.db]
  Save --> FS[MAP_CATALOG_ROOT phía backend]
  FS --> API[API danh sách và kiểm lại ID]
  API --> Select[selected_map: tên bản đồ trên UI]
  Select --> Loader[Node robot tải bản đồ]
  Loader --> Map[map → rclpy → PNG API]
  Loader --> Odom[odom/TF → rosbridge → robot.state]
  Map --> UI[Navigation]
  Odom --> UI
```

Nhấn Dừng đóng phiên HMI; không chứng minh robot đã lưu xong. Chờ robot hoàn tất file rồi mở Navigation hoặc **Làm mới danh sách**. Backend nhận YAML/YML không phân biệt hoa thường ở root hoặc một thư mục con, ảnh P5 PGM tham chiếu phải đủ byte; bỏ file tạm/symlink. ID ví dụ `test/map.yaml`, không gửi đường dẫn tùy ý từ browser. Giới hạn ảnh 8192 mỗi chiều và 12 triệu ô; list chỉ đọc header, resolve mới hash raster.

Từ 13/11/2026, `/selected_map` gửi trường `name` của catalog, đúng như UI hiển thị. Nếu backend ở máy khác, mount/sync cây thư mục robot vào `MAP_CATALOG_ROOT`, giữ tên thư mục. `ROBOT_MAP_ROOT` không còn dùng. Ví dụ backend đọc `/mnt/robot-maps/test/map.yaml`, UI hiển thị `test`, HMI gửi:

```json
{"data":"test"}
```

Topic `/selected_map`, type `std_msgs/msg/String`. Chọn ứng viên rồi **Xác nhận chọn bản đồ**: backend kiểm file, gửi STOP để xóa pose/target cũ, rồi publish lựa chọn. **Chọn điểm hiện tại** gửi AUTO qua `/cmd_in`, sau đó chọn pose/hướng trên map. Không replay tự động lựa chọn sau reconnect.

`sent` nghĩa là đã gửi publish; `observed` cần `/map` mới khớp hash ô/hình học và `/odom` mới trên cùng epoch kết nối. Đây chưa phải ACK từ robot có selection ID. Browser khác đổi map → `superseded`; rosbridge mất/nối lại → `interrupted`. UI bỏ map/pose cũ. Poll lựa chọn 1 s khi chờ, 5 s sau observed; hidden tab ngừng poll và focus/hiện lại kiểm ngay. Phát hiện thay đổi từ browser khác khi tab đang mở có thể trễ tối đa khoảng 5 s cộng thời gian HTTP; freshness pose/ROS vẫn kiểm riêng, không nới thời hạn an toàn điều khiển.

**Đối chiếu source robot 13/11/2026:** `nghe_cmd_in.py` đã có subscriber `/selected_map`, nhận tên và tìm thư mục `ban_do/<tên>`. Cần chạy phiên bản node này và kiểm `/map`, `/odom`, TF thực tế. Tên gửi đi giữ nguyên theo UI; layout chuẩn `<tên>/map.yaml` khớp cách tìm thư mục của robot. YAML/PGM đủ cho danh sách nhưng localization RTAB-Map có thể cần `rtabmap.db`. HMI không tự sửa repo robot hoặc suy ra đã tải đúng DB từ hash map.

Các bảng SQL và tài sản lịch sử được giữ nguyên, nhưng catalog JSON cũ không
được dùng làm nguồn bản đồ vận hành. Các API legacy lưu snapshot, kích hoạt
map, preview tuyến và mô phỏng mission trả `501 ROS_OPERATION_NOT_SUPPORTED`.
Chọn bản đồ robot và gửi vị trí/đích qua `/cmd_in` vẫn hoạt động; trạng thái
hoàn thành cần contract phản hồi riêng từ robot.

### Xóa bản đồ khỏi thư mục

Trong danh sách **Bản đồ trên robot**, nhấn **×** cạnh tên. Hộp thoại hỏi “Bạn có chắc muốn xóa map TÊN_MAP không?”; **Hủy** màu trắng giữ nguyên dữ liệu, **Đồng ý** màu đỏ gửi yêu cầu xóa. Danh sách được tải lại và bản đồ đang hiển thị được bỏ khỏi UI nếu vừa bị xóa. Các cửa sổ khác nhận lựa chọn hết hiệu lực ở lần kiểm tra tiếp theo.

API `DELETE /api/navigation/maps` nhận JSON `{"mapId":"test/map.yaml"}`, yêu cầu đăng nhập + CSRF. Backend xóa trong `MAP_CATALOG_ROOT`, không nhận đường dẫn tuyệt đối từ client và không phát lệnh ROS khi xóa. Không cho xóa trong lúc HMI có phiên mapping/nhiệm vụ đang chạy. Bản đồ theo layout robot `<tên>/map.yaml` là một bộ dữ liệu: nếu thư mục chỉ có một YAML và không có bản đồ bên ngoài tham chiếu ảnh trong đó, cả thư mục được xóa, gồm PGM, RTAB-Map DB và dữ liệu phụ. Với YAML ở root hoặc thư mục chứa nhiều YAML, chỉ xóa YAML được chọn và ảnh không còn được YAML khác tham chiếu; dữ liệu dùng chung được giữ.

Tài khoản backend cần quyền ghi/xóa trên mount. Nếu backend dùng bản sao đồng bộ thay vì mount trực tiếp, thao tác chỉ xóa bản sao đó; cần cấu hình đồng bộ chiều xóa để tác động thư mục trên robot. Không xóa dữ liệu SQL. Đường xóa dùng directory FD của Linux để tránh symlink đổi hướng. Các file được chuyển tạm vào `.hmi-delete-*` trước khi thu hồi; nếu filesystem lỗi giữa chừng, API báo lỗi và phần chưa thu hồi có thể còn ở thư mục ẩn này để quản trị viên kiểm tra. Không chỉnh/lưu đè bộ file trong lúc xóa; HMI không khóa được saver bên ngoài.

Các kết quả kiểm thử xóa bằng fixture ngày 12/11/2026 trong
[baseline](OPTIMIZATION_BASELINE.md) là lịch sử, không phải nghiệm thu nguồn
robot hiện tại. Chưa thử xóa trên mount robot thật. Thay đổi camera/ROS-only
không yêu cầu migration mới; giữ dữ liệu và schema đã có.

## 5. Log và xử lý lỗi

```bash
curl --fail http://127.0.0.1:3001/api/health/live
source /opt/ros/jazzy/setup.bash
source ros2_ws/install/setup.bash
ros2 topic info /selected_map -v
ros2 topic echo /selected_map --once
ros2 topic info /map -v
ros2 topic info /odom -v
ros2 run tf2_ros tf2_echo map odom
```

Các lệnh ROS trên chỉ quan sát, một số chờ dữ liệu cho tới Ctrl-C. Health live 200 chỉ xác nhận process; health ready hiện luôn 503 và chưa phản ánh readiness phần cứng. Xem stderr/stdout terminal backend (`requestId`, mã lỗi), frontend proxy, rosbridge và loader robot; không chép cookie/grant/SESSION_SECRET vào báo cáo.

| Dấu hiệu | Kiểm tra |
| --- | --- |
| `MAP_CATALOG_NOT_FOUND` | Thư mục nhìn từ backend có tồn tại/mount chưa? |
| `MAP_CATALOG_UNAVAILABLE` | Quyền đọc thư mục/YAML/PGM của tài khoản chạy backend; không dùng chmod 777. |
| Danh sách rỗng / file bị bỏ qua | YAML tham chiếu ảnh tương đối, P5 PGM đủ byte; saver còn đang ghi? |
| `MAP_NOT_FOUND`/`MAP_INVALID` lúc xác nhận | File thay đổi sau list; chờ lưu xong rồi làm mới. |
| `ROS_UNAVAILABLE` | ROSBRIDGE_URL, socket rosbridge, overlay CmdIn; không dùng /odom làm điều kiện bắt đầu SLAM. |
| Đã gửi nhưng chưa observed | Node đang chạy có subscriber selected_map, tên UI có khớp thư mục robot, có rtabmap.db, map/geometry có khớp và odom có tới. |
| Có map nhưng không có robot | Odom còn mới, poseObservationSequence sau selection, frame và TF `map ← odom`. |
| Vite socket ended/NOT_FOUND | Backend process/port và code đang chạy; dùng requestId truy log API, không coi proxy log là nguyên nhân gốc. |
| Camera không chạy | Descriptor/auth, TLS, WHEP POST/Location, UDP 8189, ROS Image metadata; đổi camera để xin grant mới. |

Báo cáo [baseline](OPTIMIZATION_BASELINE.md) là lịch sử. Kiểm hai camera thật
và H.264 đã đạt theo [VALIDATION.md](tools/ros-camera/VALIDATION.md); chưa đo
cùng SLAM, `/odom` và UI. Network mount và cấu hình máy mới cần nghiệm thu riêng.

## 6. Kiểm tra bằng dữ liệu robot thật

```bash
npm run lint --prefix frontend
npm run build --prefix frontend
npm run test:ros-live --prefix backend
```

Bài test đọc `backend/.env` nếu có; biến môi trường đã đặt được ưu tiên.
Cần rosbridge tại `ROSBRIDGE_URL`, topic `/odom` có timestamp tăng và
`twist.twist`, topic `/map`, cùng ROS_DOMAIN_ID/RMW với worker rclpy.
`ROS_LIVE_TIMEOUT_MS` mặc định 30000 ms. Test không khởi động runtime điều
khiển, không publish dữ liệu mẫu và không gửi `/cmd_in`. Thiếu cấu hình hoặc
không nhận dữ liệu là lỗi, không skip. Test xác minh trạng thái, mẫu vận tốc
đo mới và PNG từ map thật, bao gồm vùng trống `#FFFFCC`.

Các kết quả fixture/mock được ghi trước 18/11/2026 là lịch sử và không phải
bằng chứng nghiệm thu cho phiên bản này. Khi triển khai cần khởi động lại
backend và cập nhật build frontend. Test chỉ đọc không xác nhận việc robot
thực thi lệnh lái, dừng, SLAM, lưu bản đồ hay hoàn thành đích.

Kiểm tra API HMI đang chạy bằng phiên đăng nhập thật (không nhấn nút điều khiển):

```bash
HMI_LIVE_URL=https://10.1.10.32:5173 HMI_LIVE_STORAGE_STATE=/duong/dan/session.json npm run test:ros-live --prefix frontend
# Thay URL và đường dẫn bằng HMI thật, phiên đăng nhập còn hiệu lực.
```

`session.json` là storage state của phiên đăng nhập Playwright thật. Giữ file
này ngoài Git vì chứa cookie. Bài test không tự tạo server/robot giả và không
bỏ qua kiểm tra khi thiếu URL hoặc phiên đăng nhập.

Kiểm camera: giữ node nguồn chạy, dừng gateway/MediaMTX để trống UDP 5004/5006,
rồi từ repo root và đúng ROS domain:

```bash
source /opt/ros/jazzy/setup.bash
python3 tools/ros-camera/verify_camera_live.py --seconds 15
```

Test tự chạy gateway, nhận ảnh/RTP thật và giải mã H.264 trên GPU; không phát
lệnh ROS. Sau test mở lại MediaMTX và gateway. Test này chưa xác nhận video UI
hoặc `/odom` dưới tải SLAM; xem [quy trình đầy đủ](tools/ros-camera/README.md).
