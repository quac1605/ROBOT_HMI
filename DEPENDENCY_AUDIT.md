# Dependency audit — 11–12/11/2026

> Ghi chú 13/11/2026: báo cáo bên dưới ghi nhận trạng thái ngày 11–12/11. Hợp đồng `/selected_map` hiện đã đổi sang tên bản đồ đúng như UI; source robot mới đã có subscriber nhận tên. Xem [hợp đồng hiện tại](readme_ros.md#42a-chọn-bản-đồ-thực-cho-navigationpage).

Baseline: working tree HEAD `4463513` gồm 26 modified + 7 untracked; không dùng HEAD thuần làm số đo. Bốn manifest/lockfile được đọc; root chỉ có lockfile v3 `packages: {}` và không có package.json. Root lock đã bỏ sau khi tìm script cài đặt: các lệnh đều dùng `--prefix`/cwd package riêng. Không chuyển workspace, không nâng framework.

## Danh mục máy đọc được

[DEPENDENCY_INVENTORY.json](DEPENDENCY_INVENTORY.json) có **39 khai báo trực tiếp, 366 entry khóa, 597 cạnh phụ thuộc** sau khi bỏ simplify-js. Entry gồm owner, vị trí lock, tên, lockedVersion, declaredVersions, scope production/development/peer/optional, nguồn resolved và incoming edges/reason. Bao gồm gói native theo OS/CPU dù không cài trên Linux này, và metadata của local package/file link (không tính các dòng đó là bản cài độc lập). 21 cạnh chưa resolve đều là optional peer không được cài; không phải 21 package bắt buộc bị thiếu.

Tái tạo từ repo root: `python3 docs/test/scripts/dependency_inventory.py`. Inventory không thực hiện network/install và không đọc secret. 17 nhóm công cụ ngoài npm có trong trường `external` và bảng bên dưới. Baseline có 40 direct declarations, 367 entries; simplify-js là entry duy nhất bị bỏ khỏi lockfile frontend.

## Dependency trực tiếp

| Owner | Package | Khai báo → khóa | Scope | Vai trò / bằng chứng | Quyết định và rủi ro | Kiểm chứng |
| --- | --- | --- | --- | --- | --- | --- |
| frontend | `@emotion/react` | `^11.14.0` → `11.14.0` | production | MUI styled-engine peer, CSS runtime; `frontend/package-lock.json: @mui/styled-engine peerDependencies` | Giữ; bỏ sẽ phá style/MUI | build mock+remote, camera/UI browser |
| frontend | `@emotion/styled` | `^11.14.1` → `11.14.1` | production | MUI styled-engine peer; `frontend/package-lock.json: @mui/styled-engine peerDependencies` | Giữ; peer không cần import trực tiếp | build mock+remote, UI browser |
| frontend | `@mui/material` | `^9.4.0` → `9.4.0` | production | UI components/theme; `frontend/src/auth/RequireAuth.jsx:1` | Giữ; không thay framework | lint/build/browser |
| frontend | `@robot-hmi/contracts` | `file:../packages/contracts` → `0.0.0` | production | DTO/schema dùng chung qua file:; `frontend/src/clients/httpWsRobotClient.js:19` | Giữ API boundary và layout liên kết | clean install/import, Node/API |
| frontend | `@robot-hmi/control-domain` | `file:../packages/control-domain` → `0.0.0` | production | Authority, policy, stop/motion evidence; `frontend/src/clients/mockControl.js:6` | Giữ package exports; test/mock cũng là caller hợp lệ | control/teleop/recovery tests |
| frontend | `react` | `^19.2.8` → `19.2.8` | production | UI và hook lifecycle; `frontend/src/App.jsx:1` | Giữ | lint/build/browser |
| frontend | `react-dom` | `^19.2.8` → `19.2.8` | production | Mount React DOM; `frontend/src/main.jsx:2` | Giữ | build/browser |
| frontend | `react-router` | `^7.18.3` → `7.18.3` | production | Router, navigation cleanup; `frontend/src/App.jsx:2` | Giữ; Mapping eager là chủ ý | lazyRouteSafety, teleop release |
| frontend | `zod` | `^4.5.4` → `4.5.4` | production | Boundary validation; `frontend/src/clients/httpWsRobotClient.js:6` | Giữ hai patch versions; xem đánh giá dưới | schema/API/clean install |
| frontend | `zustand` | `^5.0.15` → `5.0.15` | production | Workflow/control/telemetry stores; `frontend/src/components/control/NavigationControlPanel.jsx:5` | Giữ; thu hẹp selector Navigation | browser telemetry/polling, store tests |
| frontend | `@eslint/js` | `^10.0.1` → `10.0.1` | dev/test | ESLint recommended rules; `frontend/eslint.config.js` | Giữ development | lint |
| frontend | `@playwright/test` | `^1.63.0` → `1.63.0` | dev/test | Chromium acceptance và probe; `frontend/playwright.config.js; docs/test/browser` | Giữ test dependency | browser + navigationDataLoading |
| frontend | `@types/react` | `^19.2.18` → `19.2.18` | dev/test | Editor/JSDoc ReactElement và MUI peer types; `frontend/src/components/CameraPanel.jsx JSDoc; MUI peerDependenciesMeta` | Giữ development; JS vẫn dùng type info, không có typecheck script | clean install, editor support; không tuyên bố typecheck |
| frontend | `@types/react-dom` | `^19.2.4` → `19.2.5` | dev/test | ReactDOM editor declarations, peer @types/react; `frontend/src/main.jsx; package @types/react-dom/index.d.ts` | Giữ development; không cần import runtime | clean install; không tuyên bố typecheck |
| frontend | `@vitejs/plugin-basic-ssl` | `^2.3.0` → `2.3.0` | dev/test | HTTPS dev local; `frontend/vite.config.js` | Giữ development; LAN cert có đường riêng | build, config tests |
| frontend | `@vitejs/plugin-react` | `^6.1.0` → `6.1.1` | dev/test | React transform/Fast Refresh; `frontend/vite.config.js` | Giữ development | build/lint/browser |
| frontend | `eslint` | `^10.9.0` → `10.9.1` | dev/test | Lint CLI; `frontend/package.json scripts.lint` | Giữ development; chỉ src/tooling/shared src | lint |
| frontend | `eslint-plugin-react-hooks` | `^7.1.1` → `7.1.1` | dev/test | Hook rules; `frontend/eslint.config.js` | Giữ development | lint |
| frontend | `eslint-plugin-react-refresh` | `^0.5.4` → `0.5.6` | dev/test | Fast refresh boundary rules; `frontend/eslint.config.js` | Giữ development | lint |
| frontend | `globals` | `^17.11.0` → `17.12.0` | dev/test | ESLint browser/node global definitions; `frontend/eslint.config.js` | Giữ development | lint |
| frontend | `vite` | `^8.2.2` → `8.2.2` | dev/test | Dev/build/proxy; preview; `frontend/vite.config.js; tools/run_hmi_lan.sh` | Giữ development; dev/preview không là production server hoàn chỉnh | hai mode build, browser |
| backend | `@robot-hmi/contracts` | `file:../packages/contracts` → `0.0.0` | production | DTO/schema dùng chung qua file:; `backend/src/auth/authWebSockets.js:12` | Giữ API boundary và layout liên kết | clean install/import, Node/API |
| backend | `@robot-hmi/control-domain` | `file:../packages/control-domain` → `0.0.0` | production | Authority, policy, stop/motion evidence; `backend/scripts/cmdin-demo.mjs:12` | Giữ package exports; test/mock cũng là caller hợp lệ | control/teleop/recovery tests |
| backend | `argon2` | `^0.45.1` → `0.45.1` | production | Password hash/verify; `backend/src/auth/passport.js:8` | Giữ; native ABI cần clean install | native hash/verify smoke, login API |
| backend | `connect-pg-simple` | `^10.0.0` → `10.0.0` | production | PostgreSQL session store; `backend/src/app.js:14` | Giữ; giữ bảng session | API/session regression |
| backend | `cookie-signature` | `1.2.2` → `1.2.2` | production | Verify signed SID cho WS upgrade; `backend/src/auth/authWebSockets.js:8` | Giữ direct dù express-session cũng kéo vào | auth/CSRF API tests, source audit |
| backend | `express` | `^5.2.1` → `5.2.1` | production | HTTP routing/middleware; `backend/src/app.js:10` | Giữ | API regression |
| backend | `express-rate-limit` | `^8.7.0` → `8.7.0` | production | Login throttling; `backend/src/auth/authRouter.js:2` | Giữ | auth code audit, unit integration |
| backend | `express-session` | `^1.19.0` → `1.19.0` | production | Cookie session lifecycle; `backend/src/app.js:13` | Giữ | authenticated map routes, CSRF |
| backend | `helmet` | `^8.3.0` → `8.3.0` | production | HTTP security headers; `backend/src/app.js:11` | Giữ | API regression |
| backend | `passport` | `^0.7.0` → `0.7.0` | production | Session auth integration; `backend/src/auth/passport.js:6` | Giữ | login/map route integration |
| backend | `passport-local` | `^1.0.0` → `1.0.0` | production | Username/password strategy; `backend/src/auth/passport.js:7` | Giữ | login integration |
| backend | `pg` | `^8.23.1` → `8.23.1` | production | Postgres DB, migration and repositories; `backend/scripts/assert-test-target.mjs:10` | Giữ; không đổi DB/schema | repository fake-pool, API tests; chưa chạy DB thật |
| backend | `pino` | `^10.3.1` → `10.3.1` | production | Structured log + redaction; `backend/src/logger.js:6` | Giữ | runtime imports/tests |
| backend | `ws` | `^8.22.0` → `8.22.0` | production | App WS, map WS và rosbridge; `backend/src/auth/authWebSockets.js:7` | Giữ; không thay bằng browser ROS library | fake websocket integration |
| backend | `yaml` | `^2.9.1` → `2.9.1` | production | ROS status spec + filesystem map YAML; `backend/src/ros/rosStatusSpec.js:9` | Giữ; bảo toàn parse và alias limits | catalog/spec tests |
| backend | `zod` | `^4.6.5` → `4.6.5` | production | Boundary validation; `backend/src/auth/authRouter.js:3` | Giữ hai patch versions; xem đánh giá dưới | schema/API/clean install |
| packages/contracts | `zod` | `4.5.4` → `4.5.4` | production | Boundary validation; `packages/contracts/src/camera.js:1` | Giữ hai patch versions; xem đánh giá dưới | schema/API/clean install |
| packages/control-domain | `@robot-hmi/contracts` | `file:../contracts` → `0.0.0` | production | DTO/schema dùng chung qua file:; `packages/control-domain/src/controlAuthority.js:17` | Giữ API boundary và layout liên kết | clean install/import, Node/API |

## Đã bỏ / cân nhắc thay thế

- `simplify-js ^1.2.4` (khóa 1.2.4): chỉ sketchToWaypoints.js import; hàm đó không có caller trong router/runtime/test/script/export/dynamic import. Bỏ cùng helper; `npm uninstall --prefix frontend simplify-js --offline --ignore-scripts --no-audit --no-fund` cập nhật manifest+lock bằng npm. Đây là giảm dependency/bảo trì, bundle trước đó đã tree-shake nó nên không nhận lợi ích bundle giả.
- Zod backend 4.6.5 khác frontend/contracts 4.5.4. Đo thư mục cài: backend **6,140,311 B**, frontend **5,797,652 B**, contracts **5,797,652 B**. `require.resolve` xác nhận ba realpath riêng. Dùng cùng số phiên bản vẫn không hợp nhất Node module cache hoặc ba cây cài với layout file: hiện tại; hạ backend về 4.5.4 chỉ giảm khoảng 342,659 B trên đĩa. Không có schema trao instance qua version (boundary JSON + error.name); các test hiện tại đạt. **Giữ** phiên bản, không downgrade/nâng contracts để đạt sự đồng nhất hình thức. Nếu sau này cần thống nhất, dùng npm và kiểm lại config/auth/contract tests trên cả bốn clean installs; đợt này không có benchmark chứng minh lợi ích runtime từ đổi patch.
- Giữ Emotion: peer thực của MUI styled-engine. Giữ @types React/DOM phục vụ editor/JSDoc và MUI peers; không có lệnh typecheck để báo PASS.
- Giữ bộ mock và video demo: mock là môi trường test/dev, backend remote vẫn có CAMERA_MEDIA_MODE=demo. Không thay ws/yaml/argon2 bằng implementation tự viết.

## Ngoài npm

| Dependency | Phiên bản / điều kiện | Bằng chứng | Vai trò |
| --- | --- | --- | --- |
| Node.js/npm | 22.23.3; npm 10.9.9 measured | `.nvmrc; frontend/package.json; backend/src/server.js` | runtime/build; four separate installs |
| Python | Python 3 / system ROS interpreter | `backend/src/ros/rosMapService.js; tools/ros-camera/ros_camera_gateway.py` | worker subprocess; no pip packages needed by map encoder |
| ROS 2 Jazzy + rclpy | Jazzy overlay | `tools/run_rosbridge.sh; backend/src/ros/occupancy_map_worker.py` | DDS graph, QoS, ROS worker |
| nav_msgs, geometry_msgs, tf2_msgs, std_msgs, sensor_msgs | ROS distro packages | `backend/config/ros_status.yaml; tools/ros-camera/ros_camera_gateway.py; ros2_ws/src/robot_hmi_msgs/package.xml` | OccupancyGrid, Odometry, Twist, TF, String, Int32, Image |
| robot_hmi_msgs; ament_cmake; rosidl_default_generators/runtime; colcon | repository messages; system build tools | `ros2_ws/src/robot_hmi_msgs` | CmdIn custom message; source install/setup.bash |
| rosbridge_server | ROS distro package | `tools/run_rosbridge.sh; backend/src/ros/rosbridgeClient.js` | single WebSocket for commands/status; /map uses rclpy |
| PostgreSQL + psql | 16 target Ubuntu 24.04; verify server locally | `backend/migrations; backend/scripts; HUONG_DAN_CAI_DAT_MAY_TIN_MOI.md` | users, sessions, maps history, jobs/routes/missions; psql provisioning |
| GStreamer | system packages | `tools/ros-camera/ros_camera_gateway.py:63` | gst-launch-1.0: fdsrc, rawvideoparse, videoconvert, vp8enc, rtpvp8pay, udpsink; tools/base/good/bad plugins |
| MediaMTX | v1.21.2 pinned SHA256; linux_amd64 installer | `tools/ros-camera/install_mediamtx.sh` | RTP ingest, WHEP, ICE; separate executable |
| FFmpeg/libx264 | system ffmpeg supporting lavfi/libx264 | `docs/test/scripts/generate_demo_camera_assets.mjs` | generate two synthetic MP4; needed once for clean build, also remote demo mode |
| Chromium + OS libraries | Playwright-managed browser revision | `frontend/playwright.config.js; frontend/test/*.mjs` | browser tests; npx playwright install chromium |
| bash/coreutils/findutils/grep/awk/iproute2 | system tools | `tools/run_hmi_lan.sh; tools/run_rosbridge.sh; tools/ros-camera/*.sh` | IP checks, process lifecycle, source ROS setup, checksum/tar utilities |
| curl/OpenSSL/tar | system tools | `tools/ros-camera/*.sh; tools/run_hmi_lan.sh` | MediaMTX download, hash/version verification, TLS certs, API health |
| git/OpenSSH/ca-certificates | system tools | `HUONG_DAN_CAI_DAT_MAY_TIN_MOI.md` | repository checkout and verified HTTPS/SSH |
| C++ toolchain/make/node-gyp/Python | conditional native build fallback | `backend/package-lock.json:argon2` | argon2 uses prebuilt binary when available; compilation only if target lacks one |
| Robot SLAM/map loader | external deployment | `/home/vistar/goi_nhom_dien_tu/run_on_command.py (outside repo)` | SLAM cmd_in + map_name subscriber; selected_map loader still required |
| Camera/gesture publishers and models | external robot repositories/hardware | `tools/ros-camera/README.md; readme_ros.md` | publish /image_front,/image_rear,/gesture; not an HMI npm dependency |

## Cài đặt và phạm vi kiểm chứng

Đã `npm ci --offline --no-audit --no-fund` theo thứ tự contracts → control-domain → backend → frontend trong thư mục riêng `test-results/optimization-2026-11-11/clean-install`, dùng lockfile sau sửa; cả bốn exit 0. Native argon2 hash/verify và import contracts từ frontend/backend/control-domain đạt. Không đổi node_modules của user bằng npm ci; chỉ npm uninstall gói đã bỏ ở frontend đang làm việc. Cài offline dùng npm cache có sẵn, chưa xác minh đường mạng tới registry trên máy mới.

Không thực hiện npm audit CVE hoặc tra phiên bản mới; đây là kiểm kê/giảm chi phí, không phải chứng nhận an ninh dependency. Không tự cài hệ thống, ROS, MediaMTX hay driver của repo ngoài. Arm64 cần installer MediaMTX phù hợp (script hiện pin linux_amd64); không dùng archive amd64 trên arm64.

Kết quả lint/tests/build/browser và hạn chế hardware/DB xem [OPTIMIZATION_BASELINE.md](OPTIMIZATION_BASELINE.md).
