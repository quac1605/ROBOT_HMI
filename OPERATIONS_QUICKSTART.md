# Chạy và kiểm tra ROBOT_HMI — cập nhật 13/11/2026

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

Dev/build ở cả hai mode cần `docs/public/demo/front.mp4` và `rear.mp4`. Nếu thư mục chưa có assets, cài FFmpeg có `libx264`, rồi chạy `npm run assets:demo --prefix frontend`. Generator từ chối ghi đè; khi thiếu một phần, khôi phục bộ video đã bàn giao hoặc sao lưu phần còn lại trước khi tạo lại. Video này được dùng cả khi frontend remote và backend `CAMERA_MEDIA_MODE=demo`.

## 2. Mock: một terminal, không cần DB/ROS

```bash
cd /home/vistar/projects/ROBOT_HMI/frontend
VITE_ROBOT_CLIENT=mock npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Mở `http://127.0.0.1:5173/login`, đăng nhập `admin` / `demo-only`. Đây là tài khoản mô phỏng trong browser. Navigation xem map mẫu, camera demo và điều khiển mock; Mapping tạo phiên/lịch sử mock. Reload có thể mất trạng thái mô phỏng.

## 3. Remote: backend, ROS và frontend

Tạo `backend/.env` từ `.env.example` nếu chưa có; không chép đè file đang dùng. Điền `DATABASE_URL`, `SESSION_SECRET`, `DATA_DIR` của môi trường bằng editor. Provision PostgreSQL, chạy migration hiện có `001`–`003` và tạo admin theo mục 3.3 của hướng dẫn khởi động. Tài khoản remote nằm trong bảng `users`, không dùng mật khẩu mock.

Các biến không bí mật cần đối chiếu:

```dotenv
NODE_ENV=development
HOST=127.0.0.1
PORT=3001
APP_ORIGIN=http://127.0.0.1:5173
ROBOT_ADAPTER=mock
CAMERA_MEDIA_MODE=demo
ROSBRIDGE_URL=ws://127.0.0.1:9090
ROS_MAP_ENABLED=true
ROS_MAP_SETUP=/opt/ros/jazzy/setup.bash
MAP_CATALOG_ROOT=/home/vistar/ket_qua_g3/ban_do
```

`ROBOT_ADAPTER=mock` mô tả adapter workflow legacy. Khi `ROSBRIDGE_URL` có giá trị, đường `/cmd_in`, `/map_name`, `/selected_map` vẫn phát lệnh thật. Kết nối/nối lại rosbridge tự gửi STOP. Các test của đợt này dùng fake ROS và không chạy các process sau trên robot.

| Process | Terminal/lệnh từ repo root | Trách nhiệm |
| --- | --- | --- |
| Node robot | `cd /home/vistar/goi_nhom_dien_tu` rồi `python3 run_on_command.py --source /home/vistar/projects/ROBOT_HMI/ros2_ws/install/setup.bash --khong-hien` | Nhận SLAM/STOP/AUTO; lưu bản đồ trên robot. Đây là repo ngoài HMI. |
| Rosbridge | `bash tools/run_rosbridge.sh` | Một server cho mọi command/status; cần build `robot_hmi_msgs` trước. |
| Backend | `node --env-file=backend/.env backend/src/server.js` | Auth/DB, API/WS, rosbridge; tự mở worker `/map`. |
| Frontend | `cd frontend` rồi `VITE_ROBOT_CLIENT=remote npm run dev -- --host 127.0.0.1 --port 5173 --strictPort` | Browser qua cùng origin; proxy API/WS. |

Các terminal ROS phải có cùng `ROS_DOMAIN_ID`, RMW/DDS và overlay. Build message một lần bằng `source /opt/ros/jazzy/setup.bash`, `cd ros2_ws`, `colcon build --packages-select robot_hmi_msgs`, rồi source `install/setup.bash`. Không mở rosbridge riêng cho từng topic. Không cần chạy `occupancy_map_worker.py` bằng tay khi backend đã mở nó.

Với camera thật, thêm publisher `/image_front`, `/image_rear`, gateway `python3 -u tools/ros-camera/ros_camera_gateway.py` trong môi trường ROS và MediaMTX `bash tools/ros-camera/run_mediamtx.sh`. Dùng HTTPS như [camera README](tools/ros-camera/README.md). `HMI_LAN_IP=<IPv4 thật của máy>` và `bash tools/run_hmi_lan.sh` thay thế cả terminal backend/frontend; không chạy hai backend cùng cổng. Script kiểm Node đúng `.nvmrc`. Đây là công cụ dev LAN. `vite preview` để kiểm build; triển khai lâu dài còn cần reverse proxy TLS, giám sát process, khởi động lại, logs/backup DB và cấu hình WHEP/ICE phù hợp.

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

SQL `maps/map_revisions/map_assets` và file trong `DATA_DIR` còn phục vụ snapshot lịch sử/route/mission/activation/recovery. Navigation remote lấy danh sách từ filesystem robot. Không xóa bảng SQL, database, tài khoản hoặc session; xem sơ đồ phụ thuộc trong [audit](CODEBASE_OPTIMIZATION_AUDIT.md).

### Xóa bản đồ khỏi thư mục

Trong danh sách **Bản đồ trên robot**, nhấn **×** cạnh tên. Hộp thoại hỏi “Bạn có chắc muốn xóa map TÊN_MAP không?”; **Hủy** màu trắng giữ nguyên dữ liệu, **Đồng ý** màu đỏ gửi yêu cầu xóa. Danh sách được tải lại và bản đồ đang hiển thị được bỏ khỏi UI nếu vừa bị xóa. Các cửa sổ khác nhận lựa chọn hết hiệu lực ở lần kiểm tra tiếp theo.

API `DELETE /api/navigation/maps` nhận JSON `{"mapId":"test/map.yaml"}`, yêu cầu đăng nhập + CSRF. Backend xóa trong `MAP_CATALOG_ROOT`, không nhận đường dẫn tuyệt đối từ client và không phát lệnh ROS khi xóa. Không cho xóa trong lúc HMI có phiên mapping/nhiệm vụ đang chạy. Bản đồ theo layout robot `<tên>/map.yaml` là một bộ dữ liệu: nếu thư mục chỉ có một YAML và không có bản đồ bên ngoài tham chiếu ảnh trong đó, cả thư mục được xóa, gồm PGM, RTAB-Map DB và dữ liệu phụ. Với YAML ở root hoặc thư mục chứa nhiều YAML, chỉ xóa YAML được chọn và ảnh không còn được YAML khác tham chiếu; dữ liệu dùng chung được giữ.

Tài khoản backend cần quyền ghi/xóa trên mount. Nếu backend dùng bản sao đồng bộ thay vì mount trực tiếp, thao tác chỉ xóa bản sao đó; cần cấu hình đồng bộ chiều xóa để tác động thư mục trên robot. Không xóa dữ liệu SQL. Đường xóa dùng directory FD của Linux để tránh symlink đổi hướng. Các file được chuyển tạm vào `.hmi-delete-*` trước khi thu hồi; nếu filesystem lỗi giữa chừng, API báo lỗi và phần chưa thu hồi có thể còn ở thư mục ẩn này để quản trị viên kiểm tra. Không chỉnh/lưu đè bộ file trong lúc xóa; HMI không khóa được saver bên ngoài.

Kiểm chứng chức năng xóa ngày 12/11/2026: backend `npm run test:unit` **82/82**, frontend `node --test test/*.mjs` **11/11**, Chromium `navigationRobotMapSelection.spec.js` **6/6**, lint và build remote đạt. Các ca xóa dùng thư mục tạm; browser dùng mock. Bao phủ Hủy không gửi DELETE, màu hai nút, lỗi quyền ghi, file/ảnh dùng chung, symlink, CSRF/session, rollback giữ bản lưu mới và bỏ hiển thị map đã xóa. Fixture browser đã bổ sung chờ trang Mapping mount trước khi đổi client giả hoặc hoàn tất phản hồi muộn, để kiểm đúng việc unmount Navigation; lượt chạy lại cả 6 ca đạt. Chưa thử xóa trên mount robot thật. Cần khởi động lại backend bằng source mới và tải lại frontend; không cần migration.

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

Các lệnh ROS trên chỉ quan sát, một số chờ dữ liệu cho tới Ctrl-C. Health live 200 chỉ xác nhận process; ready còn phụ thuộc dữ liệu. Xem stderr/stdout terminal backend (`requestId`, mã lỗi), frontend proxy, rosbridge và loader robot; không chép cookie/grant/SESSION_SECRET vào báo cáo.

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

Các phép cài npm/build/mock/test đã chạy trong [baseline](OPTIMIZATION_BASELINE.md). ROS thật, network mount, cấu hình máy mới và camera LAN chưa nghiệm thu trong đợt này.
