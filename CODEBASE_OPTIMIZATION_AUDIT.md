# Rà soát tối ưu — 11–12/11/2026

> Ghi chú 13/11/2026: báo cáo bên dưới ghi nhận trạng thái ngày 11–12/11. Hợp đồng `/selected_map` hiện đã đổi sang tên bản đồ đúng như UI; source robot mới đã có subscriber nhận tên. Xem [hợp đồng hiện tại](readme_ros.md#42a-chọn-bản-đồ-thực-cho-navigationpage).

Baseline là working tree `codex/combine-total`, HEAD `44635136268ebdbdf1495f1be735a6f841d2002a`, gồm **26 file sửa và 7 file mới** của luồng `/selected_map` trước task. Bản sao 351 file cùng SHA-256 được lưu trước sửa tại `test-results/optimization-2026-11-11/`; đây là nguồn so sánh, không phải HEAD thuần. Không reset/stash, không sửa repo robot/camera ngoài HMI. Không tìm thấy AGENTS.md trong repo/các thư mục cha; đã đọc CLAUDE.md và OPTIMIZATION_BASELINE.md.

Các kết quả trước đây (batch query SQL, saved-map identity, hidden ROS metadata polling, chia bundle, dedup PNG) là baseline được giữ, không tính lại là thành tích đợt này. [Số đo và test](OPTIMIZATION_BASELINE.md), [inventory](DEPENDENCY_AUDIT.md), [quickstart](OPERATIONS_QUICKSTART.md).

Trong lúc rà soát, working tree còn có thay đổi nhãn `Robot HMI` → `Robot AMR` trong `frontend/src/components/layout/AppShell.jsx` so với snapshot ban đầu. Thay đổi này được giữ nguyên và ghi riêng trong evidence, không tính là tối ưu của task.

## Phạm vi và phương pháp

Quét file/import/export/package exports, route, import động, tên asset và test/script bằng rg; đọc trực tiếp các đường runtime dưới đây. Không coi tài liệu/fixture/mock không có import runtime là code thừa. Đây là rà soát tĩnh kết hợp đo và regression, không chứng minh mọi execution path hoặc mọi phần cứng đã được nghiệm thu.

| Phạm vi | File/đường đã đối chiếu | Kết luận |
| --- | --- | --- |
| Entry/router/UI | main, App, ProtectedShell, NavigationPage, MappingPage, Map2D, NavigationControlPanel, camera/status/workspace | Giữ Mapping eager, sửa selector/polling Navigation; bỏ các component unreachable. |
| Transport và state | httpWsRobotClient, remoteTransport, remoteVelocitySender; robot/control/mapping/navigation/mission stores; navigationCoordinator, TelemetryBridge | Giữ schema/epoch/late-response fencing, immutable boundary và điều khiển. |
| Raster/map | useRosMap/useMapGrid/useOccupancyRaster, occupancyRasterController, mapCoordinates, normalizeOccupancyGrid | Poll hidden/saved và raster ownership đã có; giữ. Pose/TF freshness độc lập polling selection. |
| Backend/API | app/runtime/server, auth/session modules, navigation/mapping/maps/camera routers; control/realtime queue/registry | Không bỏ auth/revalidation, không debounce STOP. Một gateway rosbridge. |
| Database/storage | migrations 001–003, mapPersistence/mapGridService/assetStore; routes/missions/job/mapping/activation/recovery | SQL còn consumer và FK; giữ schema/data, không migration mới. |
| ROS | filesystemMapCatalog, selectedMapService, mapContentHash, rosbridgeGateway/Client, rosStatusService/spec/TF, rosMapService, worker Python; robot_hmi_msgs | Sửa extension, giảm memory hash và latency list; giữ hash/geometry/epoch/two QoS. |
| Shared packages | contracts exports/schema + control-domain authority/policy/evidence/fences | Được runtime/test sử dụng; wrapper có caller và boundary còn giữ. |
| Camera | cameraService/router, CameraPanel, NavigationCameraPanel, cameraStreamClient, whepReader; gateway/MediaMTX scripts | Sửa late WHEP session cleanup; giữ grant, tracks, rVFC và generation ownership. |
| Dependencies | bốn manifest/lockfile, root lock trống; npm incoming/peer/optional edges; ROS/Python/GStreamer/system deps | 39 direct + 366 lock entries sau sửa; chỉ bỏ simplify-js. |
| Vận hành/quality | run_hmi_lan, run_rosbridge, Vite TLS/proxy; Node/Python/browser suites, demo generator và benchmark | Thêm kiểm đúng Node; xác minh cài đặt/bộ test; docs phân biệt dev và production. |

## Ưu tiên và phát hiện

Đã thực hiện theo thứ tự: baseline → lỗi hợp đồng → polling/render → benchmark/map optimization → cleanup dependencies → regression/docs. Vị trí dùng symbol ổn định để tránh lệch số dòng sau xóa code.

| ID / ưu tiên | File / symbol | Bằng chứng và nguyên nhân | Thay đổi / lợi ích | Rủi ro, kiểm chứng | Trạng thái |
| --- | --- | --- | --- | --- | --- |
| O01 / P1 | backend/src/ros/rosbridgeGateway.js `publishSelectedMap` | Catalog `/\.ya?ml$/i`; gateway chỉ endsWith('.yaml'), khiến ID hợp lệ không publish được | Chấp nhận YAML/YML hoa thường; giữ nguyên path robot, chặn NUL | Catalog→resolve→fake publisher test cho 4 extension và invalid paths | Đã sửa |
| O02 / P2 | frontend/src/pages/NavigationPage.jsx selection effect | GET mỗi 1 s cả observed; mỗi response set object/clock mới; không pause hidden | 1 s khi sent, 5 s observed, hidden dừng; visibility/focus kiểm ngay, chỉ một request đang chạy, bỏ response muộn, không set object giống nhau | Superseded/interrupted khi visible có thể trễ 5 s + HTTP. Đây không thay STOP/freshness/lease. Browser regression + request counter | Đã sửa |
| O03 / P2 | NavigationPage `useRobotStore` | Parent dùng snapshot chỉ để suy ra mappingActive và sequence threshold, nhưng subscribe mọi velocity/pose | Subscribe booleans; children map/status vẫn nhận telemetry riêng | Probe CDP 40 telemetry updates; mapping/pose/manual/browser regression | Đã sửa |
| O04 / P2 | filesystemMapCatalog `hashPgm` | Image và raw raster đều cấp phát 12 MB ở cell cap | Convert + flip hai hàng tại chỗ; buffer raster giảm 24→12 MB | Odd middle row/negate/threshold/cross-language hash; paired 12M benchmark | Đã sửa |
| O05 / P2 | filesystemMapCatalog `listMaps` | 128 YAML/PGM validation tuần tự, list chỉ đọc header chứ không hash ảnh | 4 worker đọc có giới hạn, drain allSettled trước báo lỗi, sort sau cùng; không cache | Warm local 21 samples; quyền lỗi, partial/deleted/map rewrite. Network mount chưa đo | Đã sửa |
| O06 / P2 | frontend/src/clients/whepReader.js `connect/close/ontrack` | close trước POST trả Location không biết URL để DELETE; response muộn sau đó không cleanup | DELETE same-origin session tới muộn đúng một lần; stop track muộn | Deferred POST unit + WHEP peer browser/switch/unmount; không bỏ auth header | Đã sửa |
| O07 / P3 | 12 file trong bảng xóa bên dưới | Không còn entry/router/import/export/test/script/asset consumer | Bỏ source/asset template và empty root lock; 51,540 B repo, không phải bundle reduction | Baseline SHA/path, grep references, lint/build/browser | Đã xóa |
| O08 / P3 | frontend/package.json `simplify-js` | Chỉ helper sketch unreachable import | npm uninstall; bớt 1 direct/transitive lock entry | Clean install 4 package, không sửa lock bằng tay | Đã xóa |
| O09 / P3 | tools/run_hmi_lan.sh Node startup | Trước đây chỉ kiểm node có trong PATH, có thể chọn runtime sai .nvmrc | Fail sớm với hướng dẫn nvm use nếu không đúng 22.23.3 | bash -n, đối chiếu .nvmrc; chưa chạy launcher với robot | Đã sửa |
| O10 / P2 | backend/frontend/contracts Zod | 4.6.5 vs 4.5.4; realpath khác do package tree riêng | Giữ patch versions; đồng nhất số version không dedup runtime hoặc cài đặt | Disk đo trong dependency audit; downgrade không có lợi ích runtime chứng minh | Giữ có lý do |
| O11 / P1 | App.jsx Mapping eager | Lịch sử lazy làm chậm cleanup joystick khi route chunk tải chậm | Không lazy lại MappingPage | lazyRouteSafety và teleop release/route tests | Giữ invariant |
| O12 / P2 | MappingPage snapshot/useRosMap | Trang dùng pose, freshness, session và status; render theo pose là cần thiết | Không memo hóa rộng/đổi store để lấy số dòng | Mapping source/Stop/recovery/browser tests | Giữ |
| O13 / P2 | Map2D/useRosMap/occupancyRasterController | Context/geometry viewport ổn định, last-write/generation URL ownership, hidden poll đã có | Không viết lại raster/cache; PNG theo revision, dedup metadata giữ | Probe catalog/grid/sub/raster; frame/coordinate/zoom tests | Giữ tối ưu baseline |
| O14 / P2 | sharedRobotState + backend runtime state + robotStateService | Clone riêng cho caller/listener, schema boundary, JSON WS; có parse lặp nhưng chi phí nhỏ cho snapshot ~484 B | Không bỏ clone/parse khi chưa có bottleneck end-to-end; số đo riêng trong baseline | 10,000 operations × 7; immutable/reconnect suites | Giữ |
| O15 / P1 | outboundQueue/connectionRegistry/remoteTransport | Bounded app/map queue, state replacement khác event ordering, authEpoch/connectionEpoch khác nhau | Giữ queue và boundary, HTTP Stop không bị WS reconnect làm mất kết quả | Remote transport/outbound/control tests; fake API reconnect | Giữ |
| O16 / P1 | SQL maps/map_revisions/map_assets | Routes/missions FK và service read/write còn dùng; source FS không thay history | Giữ DB/service/model/API/dependency, không DROP/CASCADE/migration | Fake-pool read/query assertions; xem sơ đồ dưới | Giữ |
| O17 / P2 | mapPersistence `verifyReadyMaps/getSavedGrid/export` | Batch2 query/concurrency4 và một verified read/asset đã có | Không nhận lại lợi ích cũ; giữ hash checks | List8maps=2query/16reads; grid/export=2query/2reads | Giữ baseline |
| O18 / P1 | occupancy_map_worker.py | Hai QoS phục vụ transient-local và volatile; duplicate vẫn validate/hash nhưng bỏ PNG/counts | Giữ hai subscribe; cùng hash prefix/float32/doubles/frame và max12M | Python new/duplicate/source-loss benchmark + rosMapService cache-clear test | Giữ |
| O19 / P1 | selectedMapService `select/getSelection` | resolve→assert session→STOP prepare→publish; epoch/seq/hash;32 records, latestId supersedes | Giữ sent/observed distinction và không replay khi reconnect | Service/API tests: deleted map, ROS fail, multiple choice, auth, session revoke | Giữ |
| O20 / P2 | schemas/* và utils re-export | Contracts/policy dùng qua facade bởi source/test; backend/shared cần ổn định exports | Chỉ bỏ utils/stopObservation không caller; giữ các wrapper khác | Import/static scan + tests; tránh import churn không lợi runtime | Giữ có lý do |
| O21 / P2 | cameraService/CameraPanel/cameraStreamClient | 60 s grant mở phiên; generation chống callback cũ; close rVFC/reader/tracks/video | Không ép reconnect định kỳ do hiểu nhầm grant là TTL stream | Browser camera/logout/real peer fake WHEP; live LAN chưa kiểm | Giữ |
| O22 / P2 | demoAssetsPlugin + docs/public/demo | Backend remote có CAMERA_MEDIA_MODE=demo; generator/runtime route/build assets thực dùng | Giữ 2 MP4; không coi mock/development là dead code | demoAssets tests + build cả2mode | Giữ |
| O23 / P2 | API manifest/migration functions/original position dialog | API legacy còn caller client/test; migrations gọi qua backend/scripts; OriginalPositionDialog từ MissionPanel | Không xóa theo một grep runtime đơn lẻ | API/export/reference scan; repository/route tests | Giữ |
| O25 / P3 | frontend/test/navigationDataLoading.browser.js | Probe3 fail cả baseline và after: locator cũ trước khi thêm session map evidence | Cập nhật đúng thông báo chờ của phiên, giữ kiểm grid/sub/raster | 3/3 probe đạt; không đổi Mapping logic | Đã sửa test lỗi thời |
| O24 / P2 | Vite/TLS/run scripts/docs | Dev proxy allowlist, WHEP Location rewrite, TLS CA có chủ đích; tài liệu còn SQL remote và code đường cũ | Đồng bộ 8 docs + quickstart/audits; nêu process, map path riêng, node robot thiếu | Shell syntax, links/files, commands đối chiếu source; live deployment chưa chạy | Đã cập nhật |

## Các file đã xóa và truy ngược

[OPTIMIZATION_REMOVED_FILES.json](OPTIMIZATION_REMOVED_FILES.json) chứa byte count/SHA-256/path trong working-tree baseline; các file này không chứa thay đổi uncommitted trước task. Có thể đối chiếu source cũ bằng `git show 4463513:<path>` và hash đã ghi. Không đếm dòng code/comment được chuyển thành cải thiện runtime.

| File / symbol | Bằng chứng không còn dùng; thay thế hiện có |
| --- | --- |
| frontend/src/pages/GestureDetectionPage.jsx | App route /gesture redirect Navigation; gesture thực hiển thị NavigationCameraPanel. |
| frontend/src/components/MappingOperationCoordinator.jsx | ProtectedShell mount RobotOperationCoordinator → navigationCoordinator, đã quản lý mapping/jobs/recovery chung. |
| frontend/src/components/control/MappingControlPanel.jsx | Mapping chỉ camera; quyền lái ở NavigationControlPanel. Không có caller/test/script còn import. |
| frontend/src/components/navigation/NavigationLegend.jsx | Không có JSX import hoặc dynamic route/exports; Map2D có presentation/status thực dùng. |
| frontend/src/utils/sketchToWaypoints.js | Map2D không còn sketch input; không caller, test hoặc package export. simplify-js chỉ phục vụ file này. |
| frontend/src/utils/stopObservation.js | Không consumer đường frontend wrapper. Shared control-domain/stopObservation còn dùng bởi controlAuthority và exports, được giữ. |
| backend/src/ros/rosGridToSnapshot.js | Runtime đọc /map qua Python PNG worker. Module cũ không import/test/export. Shared normalize/contract validators vẫn giữ. |
| frontend/src/assets/react.svg, vite.svg, hero.png | Không import/URL/CSS reference. index.html dùng public/favicon.svg (giữ). |
| frontend/src/App.css | Template .counter/.hero/#next-steps không được import. main.jsx dùng index.css (giữ). |
| package-lock.json ở root | packages rỗng, không root manifest/workspace; scripts cài bốn package riêng. |

## SQL bản đồ: dữ liệu, đọc/ghi và phụ thuộc

```mermaid
flowchart TD
  Finish[mappingService finish_mapping] --> Persist[mapPersistence acceptFinish/runFinish/recovery]
  Persist --> Maps[(maps + map_revisions + map_assets)]
  Persist --> Assets[DATA_DIR assets: grid.json + metadata.yaml]
  Maps --> Grid[mapGridService: list/get/grid/export]
  Assets --> Grid
  Maps --> Activation[mapActivationService]
  Maps --> Route[routeService → routes]
  Maps --> Mission[missionService → missions]
  Maps --> Recovery[jobs/map persistence recovery]
  User[(users)] --> Auth[Passport + session JSON]
  Auth --> Scope[principal/idempotency/audit events]
  Scope --> Persist
  Scope --> Mission
  Sessions[(mapping_sessions)] --> Finish
  FS[MAP_CATALOG_ROOT YAML/PGM] --> Select[selectedMapService → selected_map]
```

| Thành phần | Đọc | Ghi / quan hệ |
| --- | --- | --- |
| mapPersistence | ready metadata/assets, checksum, geometry, pending jobs | maps/revisions/assets, jobs/events/mapping_sessions trong transaction; atomic asset staging. |
| mapGridService/mapsRouter | SQL list/get/saved grid, export bundle | HTTP/WS DTO, không đồng bộ catalog robot vào SQL. |
| mappingService | active session/recovery/job status | Start/Stop/Finish → mapping_sessions, idempotency/jobs/events. Stop không tự tạo bản đồ trong danh sách FS. |
| mapActivationService | getReadyMap | activation job, robot state/context; giữ ràng buộc revision. |
| routeService/repository | getReadyMap + routes by map revision | routes FK `(map_id, revision)` → map_revisions. |
| missionService/recovery | getReadyMap + missions | missions FK tương tự (DELETE RESTRICT); startup đánh dấu interrupted mission failed, không replay. |
| Auth | users + session | users password hash/enabled; session JSON passport.user. Không có FK từ maps trực tiếp tới users. jobs/events/mission principal, idempotency principal_scope vẫn là thông tin quan hệ/historical identity. |

Schema 001 có một số FK ON DELETE CASCADE sẵn; đợt này không chạy chúng, không sửa migration checksum/nội dung. Migration 002 giữ ready-map/asset bất biến; 003 hỗ trợ mapping session stopped. Không thêm migration hoặc chuyển dữ liệu. `DATA_DIR` SQL assets khác thư mục bản đồ robot. Legacy Finish vẫn lưu mock adapter grid, nên không được mô tả thành snapshot ROS thật. Loại bỏ SQL cần thiết kế thay thế cả route/mission/history/recovery trước, không chỉ thay list Navigation.

## Ràng buộc và việc còn mở

- **Robot loader thiếu `/selected_map`:** repo ngoài hiện có `/map_name` nhưng chưa subscriber này. Nhóm robot cần triển khai String absolute YAML path và phát map/odom/TF đúng; thử trên robot sau khi code loader có. HMI không tự sửa phần đó.
- **Không có ACK có selection ID:** observed chỉ chứng minh map hash và odom mới, không chứng minh RTAB-Map DB/localization đúng khi hai map giống nội dung. Bước tiếp theo là ACK/path/session ID ở robot.
- **Filesystem writer:** list/resolve không cache, partial-length/temporary/symlink bị loại; cùng-size overwrite đang diễn ra không thể chứng minh atomicity bằng YAML/PGM alone. Saver nên ghi temp rồi rename YAML cuối; mount/sync phải preserve cây và chỉ publish bộ hoàn chỉnh. Network mount latency/permissions/atomicity chưa được đo ở robot.
- **YAML contract:** P5 8-bit, trinary float32/threshold/flip theo MapPublisher hiện tại; origin yaw được hash bằng 0 theo implementation robot. Không tự tuyên bố hỗ trợ PNG/P2/16-bit hoặc map loader bất kỳ; đổi loader phải đối chiếu format/hash.
- **DB thật:** regression API auth/session dùng doubles/fake pool, native password hashing đã smoke test; không chạy PostgreSQL người dùng hay destructive migration. Schema không đổi. Muốn DB integration riêng phải thỏa `backend/scripts/assert-test-target.mjs` trước.
- **Camera:** grant expiry/revoke chặn phiên mới; backend không gọi MediaMTX để cưỡng bức ngắt peer đã mở. UI cleanup vẫn đóng stream khi đổi trang/logout. Network partition/ICE thật và revoke active media phía server cần nghiệm thu riêng nếu có yêu cầu nghiệp vụ.
- **Production/máy mới:** run_hmi_lan và vite preview chưa thay reverse proxy/process manager/TLS deployment. MediaMTX installer pin amd64; arm64 cần artifact đúng kiến trúc. Npm offline clean install không chứng minh máy mới có mạng/cache hoặc ROS hardware đầy đủ.

Không mở test trên robot thật, không sửa `.env`/secrets, không xóa bảng/file bản đồ. Báo cáo dependency và evidence nằm ở root được Git quản lý (untracked mới cần đưa vào commit khi bàn giao), không chỉ nằm trong docs bị ignore.
