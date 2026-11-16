# ROBOT_HMI

**Current guidance 13/11/2026:** [OPERATIONS_QUICKSTART.md](OPERATIONS_QUICKSTART.md), [CODEBASE_OPTIMIZATION_AUDIT.md](CODEBASE_OPTIMIZATION_AUDIT.md), [DEPENDENCY_AUDIT.md](DEPENDENCY_AUDIT.md). Baseline included existing uncommitted `/selected_map` work. Keep MappingPage eager (joystick cleanup), two map QoS, STOP/freshness/session boundaries and SQL map history. Navigation remote uses filesystem map names and supports confirmed file deletion. No new migration.

Web HMI cho robot ROS 2 Jazzy. Frontend React/Vite, backend Express + PostgreSQL, nối ROS qua rosbridge.
Máy dev: Ubuntu 24.04, repo tại `/home/vistar/projects/ROBOT_HMI`.

## Cấu trúc

| Thư mục | Vai trò |
|---|---|
| `frontend/` | React 19 + Vite 8 + MUI. Mode `mock` (giả lập trong browser) hoặc `remote` (gọi backend) |
| `backend/` | Express 5, session/argon2, PostgreSQL, WebSocket. Nối ROS qua `ROSBRIDGE_URL` |
| `packages/contracts`, `packages/control-domain` | Thư viện JS dùng chung (`file:` dependency) |
| `ros2_ws/src/robot_hmi_msgs` | Gói interface ROS 2: `CmdIn.msg`, `Joystick.msg` (kiểu của `/cmd_in`). Phải `colcon build` trước khi chạy rosbridge |
| `tools/ros-camera/` | Gateway camera ROS → GStreamer VP8/RTP → MediaMTX → WebRTC |
| `tools/ros-map/` | Luồng bản đồ `/map` (worker `rclpy` đọc trực tiếp qua DDS) |
| `readme_ros.md` | Tài liệu đầy đủ về topic ROS, kiểu dữ liệu, sơ đồ; mục 0 là nhật ký thay đổi |

Trong chế độ vận hành `remote`, bản đồ live của Navigation/Mapping lấy từ ROS 2 `/map` và vị trí robot lấy từ `/odom`; TF đưa pose về frame bản đồ khi cần. Navigation remote chọn YAML/PGM thật từ `MAP_CATALOG_ROOT`, gửi đúng tên UI qua `/selected_map`; chỉ hiện sau hash map khớp + odom mới. SQL snapshot còn cho history/route/mission, không là nguồn danh sách Navigation remote. Khi `/map` thiếu, live view chờ hoặc báo lỗi thay vì dùng lưới mock. `ROBOT_ADAPTER=mock` hiện mô phỏng phần điều khiển/quy trình và không thay thế hai nguồn dữ liệu ROS live này. Giới hạn đã xác nhận: `finish_mapping` của backend vẫn lưu grid từ mock adapter, nên map lịch sử mới lưu trong `remote` chưa bảo đảm là dữ liệu ROS; xem `OPTIMIZATION_BASELINE.md`.

## Git và branch (ghi nhận lịch sử 2026-10-27; kiểm git status trước khi pull)

- Remote `origin`: `https://github.com/quac1605/ROBOT_HMI.git`. Branch: `main`, `combine`, `combinev2`, `hihi`, `codex/stage9-ubuntu`, `codex/combine-total`.
- Branch đang làm: **`codex/combine-total`**, nhánh từ `combinev2`, gộp ROS bridge của `combinev2` với UI và camera của `combine`, có thêm `/map`.
- Nhánh `codex/topicMap` (quac1605) đã merge vào `codex/combine-total` ngày 2026-10-23 và không còn trên GitHub.
- Thấy branch trên GitHub mà local không có: chạy `git fetch --prune` (git không tự cập nhật danh sách branch remote).
- Lấy commit mới của nhánh đang làm: `git pull --ff-only`. Sau khi pull, nếu `ros2_ws/src/robot_hmi_msgs/msg/*.msg` có đổi thì build lại gói (xem mục "Một lần sau khi clone hoặc pull").

## Hợp đồng topic ROS (cập nhật 2026-11-13)

| Topic | Chiều | Kiểu | Nội dung | Code |
|---|---|---|---|---|
| `/cmd_in` | HMI → robot (backend publish) | `robot_hmi_msgs/msg/CmdIn` | `{ target: PoseStamped[], mode: 'SLAM'\|'MANUAL'\|'AUTO'\|'STOP', joystick: { v_m, v_rad }, original_poss: PoseStamped }` | `packages/contracts/src/cmdIn.js`, `backend/src/services/cmdInService.js`, `backend/src/ros/rosbridgeGateway.js` |
| `/selected_map` | HMI → robot | `std_msgs/msg/String` | Tên bản đồ đúng như UI, ví dụ `Phòng_B2`. Source robot đã có subscriber nhận tên; chưa nghiệm thu thực tế. `sent` khác `observed`, chưa có ACK ID | `filesystemMapCatalog.js`, `selectedMapService.js` |
| `/map_name` | HMI → robot (backend publish) | `std_msgs/msg/String` | `data` là tên map đã nhập; node nghe_cmd_in.py đã subscribe; gửi trước SLAM | `backend/src/ros/rosbridgeGateway.js` |
| `/cmd_vel` | ROS → HMI (backend subscribe) | `geometry_msgs/msg/Twist` | Lệnh vận tốc của node điều khiển (`mpc_controller`), không phải vận tốc đo: `linear.x` (m/s), `angular.z` (rad/s); quá 1500 ms thì giá trị hiển thị về 0 | `backend/config/ros_status.yaml`, `backend/src/services/rosStatusService.js` |
| `/odom` | robot → HMI | `nav_msgs/msg/Odometry` | x, y, yaw; quyết định `rosConnected` | như trên |
| `/tf`, `/tf_static` | robot → HMI | `tf2_msgs/msg/TFMessage` | Transform `map ← odom` để tính `mapPose` và vẽ robot lên `/map` | `backend/src/ros/rosTfTransforms.js`, `rosStatusService.js` |
| `/map` | robot → HMI | `nav_msgs/msg/OccupancyGrid` | Lưới bản đồ, đọc bằng worker `rclpy` (không qua rosbridge) | `backend/src/ros/rosMapService.js`, `occupancy_map_worker.py` |
| `/image_front`, `/image_rear` | robot → HMI | `sensor_msgs/msg/Image` | `bgr8` 640×360, đi đường camera riêng | `tools/ros-camera/` |
| `/gesture` | `gesture_node` → HMI (backend subscribe) | `std_msgs/msg/Int32` | Cử chỉ đã lọc, chỉ từ cam trước: 0 `MoveForward`, 1 `Halt`, 2 `MoveInReverse`, 3 `Left`, 4 `Right`, 5 `None`. Quá 1000 ms không có gói → `gesture.status='lost'`. Chỉ hiển thị, không lái robot | `packages/contracts/src/gesture.js`, `rosStatusService.js`, `NavigationCameraPanel.jsx`; hợp đồng: `INTERFACE.md` (team gesture) |

Cách đọc nhanh:
- Mode: bắt đầu mapping → `SLAM`; dừng/lưu mapping → `STOP`. Bật switch manual → `MANUAL`; tắt switch và trả lease → `AUTO`. Chọn điểm hiện tại hoặc đích cập nhật `original_poss`/`target` và phát `AUTO` ngay. "Yêu cầu dừng"/hủy nhiệm vụ → `STOP`. Chỉ `AUTO` có `target`; `AUTO` và `STOP` luôn gửi joystick 0.
- `original_poss.header.stamp = 0` nghĩa là chưa chọn pose ban đầu. Chưa nhập thì tạo nhiệm vụ trả `409 ORIGINAL_POSITION_REQUIRED`.
- Nhả joystick gửi stop với `keepMode: true`, giữ mode.
- Khi rosbridge mở kết nối (cả lúc nối lại), `/cmd_in` phát `STOP` với target rỗng, không phát lại đích cũ; sau đó chỉ phát khi có lệnh được chấp nhận. STOP vẫn được gửi khi chưa đủ feedback; motion có guard riêng. `ROBOT_ADAPTER=mock` không vô hiệu hóa đường command rosbridge.
- Thiếu TF `map ← odom` thì vẫn có X/Y/yaw dạng số nhưng `mapPose=null`, không vẽ robot lên bản đồ.
- Phía robot phải theo hợp đồng này và build cùng bản `robot_hmi_msgs`. **Chưa xác nhận với nhóm robot.**
- Chi tiết từng trường: `readme_ros.md` mục 3 và 4.

## Nhật ký thay đổi trên `codex/combine-total`

Mới nhất ở trên. Mỗi đợt ghi: ai, commit nào, đổi gì, và việc cần làm sau khi pull.

### Chưa commit (2026-10-27): trạng thái cử chỉ từ `/gesture` (Hiep)

- Backend subscribe `/gesture` (`std_msgs/msg/Int32`) theo `INTERFACE.md` của team gesture, mục `status.gesture` trong `ros_status.yaml` (tùy chọn, timeout 1000 ms = `lost_sec`).
- `robot.state` thêm `gesture: { status: detected|none|unknown|lost, code, name } | null`; bảng mã ở `packages/contracts/src/gesture.js`.
- Ô "Trạng thái" cạnh Cam trước/Cam sau ở trang Điều hướng và trang "Phát hiện Người & Cử chỉ" hiện: Đi tới / Dừng / Đi lùi / Sang trái / Sang phải / Chưa nhận diện / Mất tín hiệu / Không xác định. Đang xem cam sau thì ghi thêm "(cam trước)".
- Đã chốt: chỉ nhận diện qua cam trước; không khoá người chủ (không subscribe `/people/*`).
- Còn chờ team gesture: node có publish trong ~3,2 s khởi động không; lý do chi tiết khi ra mã 5; `gesture_node` không bật `/cmd_vel`.

### Đợt 4 (2026-10-23 → 26): `/cmd_vel` thay `/cmd_out`, đổi cấu trúc `CmdIn`, nút và zoom (quac1605, `0eb35e2`…`2cf5753`)

- HMI subscribe `/cmd_vel` (Twist do `mpc_controller` advertise) thay cho `/cmd_out`: `ros_status.yaml`, `rosStatusService.js`, test `rosStatus*.test.mjs`.
- `CmdIn.msg`: mode chữ hoa (`SLAM`/`MANUAL`/`AUTO`/`STOP`), `original_poss: geometry_msgs/PoseStamped` thay `has_original_position` + `original_position`. Xoá `OriginalPosition.msg`. `Joystick.msg`: `linear`/`angular` → `v_m`/`v_rad`.
- `cmdInService` có `setMode`, `setTarget`, `setOriginalPose`; publisher gọi `resetForConnection()` khi nối lại rosbridge để phát `STOP`. Tắt switch manual/trả lease → `AUTO`. `motionInhibited` lúc khởi động mặc định `false`.
- Frontend: nút điều khiển mới trong `NavigationControlPanel.jsx` (thêm `NavigationControlContext.js`), zoom/kéo bản đồ trong `Map2D.jsx`, sửa `NavigationPage.jsx`, `MissionPanel.jsx`. Test mới: `frontend/test/teleopManualRelease.test.mjs`, `docs/test/browser/mapZoomGestures.spec.js`, `navigationPoseSelection.spec.js`.
- Cập nhật `HUONG_DAN_KHOI_DONG_...md`, `readme_ros.md`.
- **Sau khi pull:** build lại `robot_hmi_msgs` (xoá `OriginalPosition.msg` nên nên xoá `ros2_ws/build/robot_hmi_msgs` trước). Node robot phải đổi tên trường và so sánh mode chữ hoa.

### Đợt 3 (2026-10-23): TF và vị trí robot trên bản đồ (quac1605, `e0f4bdf` + merge `b816104`)

- Backend subscribe thêm `/tf`, `/tf_static` trên cùng kết nối rosbridge (`backend/src/ros/rosTfTransforms.js`, mới). `rosStatusService` ghép TF với `/odom` để tính `mapPose`.
- `robot.state` (WebSocket) có thêm trường `mapPose: { frameId, x, y, yaw } | null` (`packages/contracts/src/robotState.js`).
- Frontend vẽ marker và mũi tên hướng của robot lên bản đồ ROS: `frontend/src/utils/rosMapPose.js` (mới), `useRosMap.js`, `Map2D.jsx`, `RosNavigationWorkspace.jsx`, `NavigationPage.jsx`, `MappingPage.jsx`. `RobotStatusCard` hiện X/Y/yaw từ `/odom`.
- `rosMapService.js` và `occupancy_map_worker.py` sửa thêm cho luồng `/map`.
- Test mới: `backend/test/rosTfTransforms.test.mjs`, `backend/test/rosMapService.test.mjs`, `frontend/test/rosMapPose.test.mjs`. `npm run test:unit` của backend nay chạy 4 file.
- Nhánh `codex/topicMap` tách từ `702c001`, trước đợt 1, nên còn tên cũ (`cmdOut.test.mjs`). Merge `b816104` đã gộp về tên mới; đã kiểm tra không còn `cmdOut` trong code.
- Xoá hai ảnh `Screenshot 2026-10-16 *.png` ở thư mục gốc; cập nhật `readme_ros.md`, `tools/ros-map/README.md`, `HUONG_DAN_KHOI_DONG_...md`.
- **Sau khi pull:** không cần làm gì thêm. Robot phải publish TF `map → odom` thì marker mới hiện.

### Đợt 2 (2026-10-22): `/cmd_in` thành message riêng `CmdIn` (Hoang-Linh Nguyen, `389d9dc`)

- `/cmd_in` đổi từ `std_msgs/msg/String` (chứa JSON) sang message riêng `robot_hmi_msgs/msg/CmdIn`, thuộc gói mới `ros2_ws/src/robot_hmi_msgs`. `target` là `geometry_msgs/PoseStamped[]` thật.
- Cấu trúc gói đổi: `velocity` → `joystick`, `emergency` → `stop`, thêm mode `slam` và trường `original_position`. ROS không có null nên dùng `target` rỗng và cờ `has_original_position=false`. `toRosCmdIn()` trong `cmdIn.js` đổi JSON nội bộ sang message; `poseToPoseStamped` dựng từng đích.
- Nhả joystick và dừng trước khi lưu bản đồ gửi `POST /api/control/stop` với `keepMode: true`: robot dừng nhưng mode giữ nguyên. Trả/hết hạn quyền lái (lệnh vận tốc 0) cũng không đổi mode.
- Thêm vị trí ban đầu: hộp thoại `OriginalPositionDialog.jsx` hiện khi bấm "Bắt đầu" lần đầu; API `GET`/`PUT /api/navigation/original-position` (theta tính bằng rad), chỉ giữ trong bộ nhớ backend. Chưa nhập thì tạo nhiệm vụ trả `409 ORIGINAL_POSITION_REQUIRED`.
- `backend/scripts/cmdin-demo.mjs` phát thêm các bước `slam`, vị trí ban đầu, nhiệm vụ 2 đích, hủy nhiệm vụ.
- `.gitignore` bỏ qua `ros2_ws/build/`, `ros2_ws/install/`, `ros2_ws/log/`.
- **Sau khi pull:** build `robot_hmi_msgs` một lần, và mọi terminal chạy rosbridge, `ros2 topic echo /cmd_in` hay node robot đều phải `source ros2_ws/install/setup.bash`. Thiếu bước này thì rosbridge từ chối advertise `/cmd_in`.

### Đợt 1 (2026-10-21): đổi chéo tên `/cmd_in` và `/cmd_out` (Hiep, `b0e2703` + `13f0426`)

- Đổi chéo tên cho đúng góc nhìn của robot: `/cmd_in` là lệnh HMI → robot, `/cmd_out` là vận tốc robot → HMI.
- Identifier đổi theo: `cmdOut*` → `cmdIn*` (`CMD_IN_TOPIC`, `buildCmdInMessage`, `createCmdInService`, `runtime.cmdInService`, script `backend/scripts/cmdin-demo.mjs`, test `backend/test/cmdIn.test.mjs`).
- Lúc này `/cmd_in` còn là `std_msgs/msg/String` chứa JSON `{ target: null, mode: 'emergency'|'auto'|'manual', velocity }`. Đợt 2 đã thay bằng message `CmdIn`.
- `13f0426` chỉ cập nhật `CLAUDE.md` (ghi chú branch và hợp đồng topic).

### Ý tưởng chưa làm

- Gộp x, y, yaw và vận tốc vào một message `/cmd_out` thay cho `/odom`.

## Môi trường đã setup (2026-10-19, bổ sung 2026-10-23)

- **Conda env `robot-hmi`**: chỉ chứa Node **22.23.3** (bản chính thức từ nodejs.org, giải nén vào `$CONDA_PREFIX`; conda-forge không có bản này). **Không có Python** → `python3` vẫn là `/usr/bin/python3`, nên ROS/rclpy chạy được khi env đang bật. Không cài thêm python vào env này.
- `conda config --set auto_activate_base false` (tránh conda base đè Python của ROS).
- **ROS 2 Jazzy** qua apt: `ros-jazzy-desktop`, `ros-dev-tools`, `ros-jazzy-rosbridge-suite`. Không source trong `~/.bashrc`, chỉ source ở terminal cần ROS.
- **`ros2_ws`**: đã build `robot_hmi_msgs` ngày 2026-10-27 (`ros2 interface show robot_hmi_msgs/msg/CmdIn` chạy được).
- **GStreamer**: có sẵn các plugin `rawvideoparse`, `videoconvert`, `vp8enc`, `rtpvp8pay`.
- **PostgreSQL** (apt, systemd): role `robot_hmi`, database `robot_hmi_dev`, migration đã chạy.
- **`backend/.env`** (chmod 600, không commit): `DATABASE_URL`, `SESSION_SECRET` (`openssl rand -hex 32`), `DATA_DIR=/home/it/.local/share/robot-hmi/dev`, `ROSBRIDGE_URL=ws://127.0.0.1:9090`, `TRUST_LOOPBACK_PROXY=true`, `CAMERA_MEDIA_MODE=demo`.
- Admin HMI: `it-vkist`.
- **Chưa có**: MediaMTX, chứng chỉ dev, gói ROS `camera` (repo riêng, không nằm trong folder này).

## Một lần sau khi clone hoặc pull

```bash
cd /home/vistar/projects/ROBOT_HMI

# 1. Dependencies JS (khi package-lock.json đổi)
source "$HOME/.nvm/nvm.sh"
nvm use
npm ci --prefix packages/contracts && npm ci --prefix packages/control-domain \
  && npm ci --prefix backend && npm ci --prefix frontend

# 2. Gói message ROS cho /cmd_in (khi ros2_ws/src/robot_hmi_msgs đổi)
source /opt/ros/jazzy/setup.bash
(cd ros2_ws && colcon build --packages-select robot_hmi_msgs)
source ros2_ws/install/setup.bash && ros2 interface show robot_hmi_msgs/msg/CmdIn   # kiểm tra
```

## Luồng 1: Chỉ frontend, chế độ mock (không cần backend/DB/ROS)

```bash
source "$HOME/.nvm/nvm.sh"
nvm use
cd /home/vistar/projects/ROBOT_HMI/frontend
VITE_ROBOT_CLIENT=mock npm run dev
```

## Luồng 2: Frontend + backend + ROS (mỗi lệnh một terminal)

```bash
# T1: rosbridge (bỏ qua nếu ROSBRIDGE_URL để trống)
#     Phải source cả ros2_ws, nếu không rosbridge không biết kiểu CmdIn và từ chối advertise /cmd_in
cd /home/vistar/projects/ROBOT_HMI
source /opt/ros/jazzy/setup.bash && source ros2_ws/install/setup.bash
bash tools/run_rosbridge.sh      # một server :9090 cho mọi topic

# T2: backend
source "$HOME/.nvm/nvm.sh" && cd /home/vistar/projects/ROBOT_HMI && nvm use
node --env-file=backend/.env backend/src/server.js               # 127.0.0.1:3001

# T3: frontend
source "$HOME/.nvm/nvm.sh" && cd /home/vistar/projects/ROBOT_HMI && nvm use
cd frontend
VITE_ROBOT_CLIENT=remote npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Mở **`http://127.0.0.1:5173/login`** (phải là `127.0.0.1`, không dùng `localhost`, vì backend kiểm tra `APP_ORIGIN`).
Kiểm tra: `curl http://127.0.0.1:3001/api/health/live` → 200. `ready` trả 503 khi chưa có `/odom`, đây là hành vi đúng thiết kế.

Xem HMI phát gì và robot gửi gì (terminal riêng, đã source cả `ros2_ws`):

```bash
ros2 topic echo /cmd_in robot_hmi_msgs/msg/CmdIn   # chỉ có gói khi có thao tác trên giao diện
ros2 topic echo /cmd_vel --once
ros2 topic echo /odom --once
ros2 run tf2_ros tf2_echo map odom                  # có transform thì robot mới hiện trên /map
```

Phát thử chuỗi lệnh `/cmd_in` mà không cần giao diện (cần T1 đang chạy):
`source "$HOME/.nvm/nvm.sh" && cd /home/vistar/projects/ROBOT_HMI && nvm use && node backend/scripts/cmdin-demo.mjs ws://127.0.0.1:9090`.

## Luồng 3: Camera ROS thật (cần thêm)

Một lần: `bash tools/ros-camera/install_mediamtx.sh && bash tools/ros-camera/create_dev_cert.sh`.
Đổi `.env`: `CAMERA_MEDIA_MODE=ros`, `CAMERA_WHEP_BASE_URL=https://127.0.0.1:8889`, `APP_ORIGIN=https://127.0.0.1:5173`.

```bash
bash tools/ros-camera/run_mediamtx.sh                                           # MediaMTX
source /opt/ros/jazzy/setup.bash && python3 -u tools/ros-camera/ros_camera_gateway.py   # gateway
HTTPS=true VITE_ROBOT_CLIENT=remote npm run dev -- --host 127.0.0.1 --port 5173 --strictPort  # frontend (trong frontend/)
```
Ảnh phải là `bgr8` 640×360. Truy cập từ máy khác trong LAN: xem `HUONG_DAN_KHOI_DONG_WEB_APPLICATION_CHO_NGUOI_MOI.md`; thay đường dẫn checkout theo máy triển khai.

## Database và tài khoản

```bash
cd /home/vistar/projects/ROBOT_HMI/backend
MIGRATE_DATABASE=true node --env-file=.env scripts/migrate.mjs     # → MIGRATION_CHECKED_OR_APPLIED

read -rp 'User: ' PROVISION_ADMIN_USERNAME; read -rsp 'Pass: ' PROVISION_ADMIN_PASSWORD; echo
export PROVISION_ADMIN_USERNAME PROVISION_ADMIN_PASSWORD
PROVISION_ADMIN=true node --env-file=.env scripts/provision-admin.mjs  # → ADMIN_CREATED
unset PROVISION_ADMIN_USERNAME PROVISION_ADMIN_PASSWORD
```
- Username 3–64 ký tự `[A-Za-z0-9_-]`; mật khẩu ≥ 12 byte.
- Script **không đổi mật khẩu** user đã tồn tại (`ADMIN_ALREADY_EXISTS_UNCHANGED`). Chưa có CLI đặt lại mật khẩu được kiểm chứng; không xóa user để chạy lại provision. Việc khôi phục tài khoản cần quy trình riêng giữ nguyên user ID, lịch sử và thu hồi session cũ.
- Script migrate/provision cố ý ẩn lỗi. Lỗi thường gặp: `.env` chưa lưu hoặc còn trống, mật khẩu DB có ký tự đặc biệt làm hỏng URL, username quá ngắn.

## Test và lint

```bash
# Chạy từng lệnh từ repo root; subshell giữ nguyên cwd sau mỗi lệnh.
(cd backend && npm run test:unit)                                      # một số test cần bind loopback
(cd backend && ROSBRIDGE_URL=ws://127.0.0.1:9090 npm run test:ros-live)   # chủ động phát topic test riêng
(cd frontend && node --test test/*.mjs)
(cd frontend && npm run lint -- --max-warnings=0)
(cd frontend && VITE_ROBOT_CLIENT=mock npm run build)                   # hoặc remote
(cd frontend && VITE_ROBOT_CLIENT=mock node ../docs/test/scripts/run_browser_tests.mjs)
```

Baseline và kết quả kiểm chứng các tối ưu bước 0–5 được ghi trong `OPTIMIZATION_BASELINE.md`. Test trình duyệt cần Chromium và quyền mở cổng loopback `127.0.0.1:4173`. Kết quả đã xác minh ngày 2026-10-29 trên môi trường có quyền loopback: backend unit **36/36**, Node trong `docs/test/` **206/206**, Playwright **69/69** test đạt. Các test này không thay phép đo `/map` và `/odom` trên robot thật.

## Lưu ý

- `ROBOT_ADAPTER` hiện là `mock`, `hardwareReady=false`, nhưng gateway rosbridge vẫn phát `/cmd_in` thật khi có `ROSBRIDGE_URL`. Không coi adapter mock là môi trường cách ly robot; dùng frontend mock hoặc fake rosbridge cho test.
- Backend chỉ nghe loopback; Vite proxy `/api`, `/ws`, `/map-stream` vào `HMI_BACKEND_URL` (chỉ chấp nhận `127.0.0.1:3001`/`3002`).
- `TRUST_LOOPBACK_PROXY=true` để tránh lỗi `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` khi chạy qua Vite proxy.
- Không commit `.env`, chứng chỉ trong `tools/ros-camera/.local/`, `tools/ros-camera/.bin/`, hoặc `ros2_ws/build|install|log/`.
- `original_position` chỉ nằm trong bộ nhớ backend: khởi động lại backend thì phải nhập lại trước nhiệm vụ đầu tiên.


Kiểm chứng 12/11/2026: backend74, frontend10, docs Node216, Python3 và probe data-loading3 đạt. Chromium84 kịch bản đã có kết quả đạt (full run83 pass/1 cache504, suite lỗi chạy lại4/4). Chi tiết môi trường, giới hạn, số đo trước/sau ở OPTIMIZATION_BASELINE.md; không phải nghiệm thu robot thật.
