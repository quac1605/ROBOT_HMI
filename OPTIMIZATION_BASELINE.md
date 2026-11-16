# Baseline và kiểm chứng tối ưu bước 0–5

Ngày đo: 2026-10-29. Baseline được cố định tại commit `c951945` trên nhánh `codex/combine-total`; working tree `ROBOT_HMI` sạch trước khi sửa. Repository ROS 2 riêng tại `/home/vistar/projects/ros2_ws` có ba thay đổi camera từ trước và không nằm trong phạm vi tối ưu này. Môi trường: Node 22.23.3 theo `.nvmrc`, Vite 8.2.2, Ubuntu, dependencies đã cài sẵn. Thời gian dưới đây là một lần chạy `/usr/bin/time` trên máy này, dùng để tham chiếu; không đủ để kết luận cải thiện tốc độ build nhỏ.

Trong chế độ vận hành `remote`, lưới live của Navigation và Mapping lấy từ topic ROS 2 `/map` qua worker `rclpy` và `/api/ros-map`; pose/odom lấy từ `/odom` qua rosbridge, dùng TF khi cần đưa marker về frame bản đồ. Từ 13/11/2026, Navigation remote chọn bản đồ YAML/PGM từ `MAP_CATALOG_ROOT`, gửi tên hiển thị qua `/selected_map`, rồi chờ `/map` khớp và `/odom` mới; snapshot SQL không còn là danh sách lựa chọn trên trang này. Client `mock` vẫn dùng bản đồ mẫu/snapshot lịch sử để phát triển và kiểm thử. `MappingPage` truyền `null` cho `useMapGrid` ở live `remote` và không hiển thị lưới mock khi `/map` chưa sẵn sàng; nhánh saved vẫn đọc grid đã lưu. Đây là kết luận từ luồng code, chưa phải phép đo tần suất hay độ trễ ROS thực. Các probe frontend bên dưới dùng client mock/fake API để đếm lời gọi và không đo topic ROS 2.

## Bước 0: số liệu trước khi sửa

| Kiểm tra | Baseline | Cách đo |
| --- | --- | --- |
| Build `remote` | Thành công; JS chính 946.83 kB, gzip 287.44 kB; wall 0.87 s; RSS tối đa 633,992 KB | `VITE_ROBOT_CLIENT=remote /usr/bin/time -f 'WALL_S=%e MAX_RSS_KB=%M' npm run build --prefix frontend -- --outDir /tmp/robot-hmi-baseline-remote-20261029 --emptyOutDir` |
| Build `mock` | Thành công; JS chính 946.82 kB, gzip 287.44 kB; wall 0.73 s; RSS tối đa 634,144 KB | Lệnh trên với `VITE_ROBOT_CLIENT=mock` và output directory riêng |
| Build thiếu mode | Exit 0, nhưng bundle lỗi khi tải vì `VITE_ROBOT_CLIENT` không hợp lệ | Build không đặt biến môi trường và kiểm tra `frontend/src/clients/index.js` |
| Frontend Node tests | Pass | `cd frontend && node --test test/*.mjs` |
| Backend unit tests trong sandbox mặc định | 2/4 file pass; hai file cần bind `127.0.0.1` bị `EPERM` trước khi chạy assertion | `cd backend && npm run test:unit` |
| Node tests trong `docs/test/` | 24/25 file pass; `demoAssets.test.mjs` cần mở HTTP loopback nên bị `EPERM` | `node --test docs/test/clients/*.test.js docs/test/integration/*.test.js docs/test/schemas/*.test.js docs/test/state/*.test.js docs/test/utils/*.test.js docs/test/stage7/*.test.mjs docs/test/stage8/*.test.mjs` |
| Lint | Lỗi biến/hàm `zoom` không được sử dụng trong `frontend/src/components/map/Map2D.jsx` | `cd frontend && npm run lint -- --max-warnings=0` |

Vite đã cảnh báo chunk chính vượt ngưỡng 500 kB ở cả hai mode. Đây là số liệu bundle, không phải bằng chứng về một điểm nghẽn runtime. Không có phép đo tốc độ build lặp lại đủ để định lượng thay đổi nhỏ.

## Các bước đã thực hiện

| Bước | Thay đổi | Kiểm chứng chính |
| --- | --- | --- |
| 0 — cố định baseline và sửa lỗi rõ ràng | Ghi hash commit baseline và phép đo trước sửa; chặn build thiếu/sai `VITE_ROBOT_CLIENT`; bỏ hàm `zoom` không được gọi; chuyển đếm ô OccupancyGrid sau kiểm tra revision trùng. | Build hai mode và mode thiếu; lint; 2 test Python cho bản mới và revision trùng. |
| 1 — giảm đọc backend | Batch query asset khi liệt kê map, giới hạn 4 map đọc đồng thời, vẫn kiểm size/hash; tái sử dụng bytes đã xác minh cho saved grid và export. | So sánh DB query, asset read, output, lỗi asset thiếu/hash sai; backend unit 36/36 và cú pháp query trên PostgreSQL local. |
| 2 — giảm request frontend | Giữ selected map ổn định khi catalog không đổi; tạm dừng polling ROS ở saved view/tab ẩn; live Mapping `remote` chỉ dùng `/map`, saved view vẫn dùng grid lịch sử. | Probe đếm lời gọi và raster; Playwright toàn bộ 67/67 trước thay đổi nguồn live cuối, rồi 6/6 kịch bản Mapping và 3/3 probe sau thay đổi đó. |
| 3 — giảm chi phí tải trang | Tách shell được bảo vệ và Navigation thành chunk tải theo route; giữ Mapping tải sẵn để chuyển khỏi Navigation dừng điều khiển tức thì; chọn client `mock`/`remote` bằng nhánh tĩnh để loại mã của mode kia ở build production. | Đo bytes và số request JS trên `/login` bằng Chromium production; mô phỏng chunk tải chậm khi đang lái; build hai mode, lint, Node tests và Playwright. |
| 4 — tối ưu hot path có profiler | Thay kiểm tra tập các byte của mỗi OccupancyGrid bằng phép lọc `bytes.translate` chạy trong C; giữ kiểm revision, domain giá trị và nội dung PNG. | cProfile và A/B bảy lượt với cùng lưới 2048², so snapshot/PNG bằng SHA-256, Python unit 3/3. |
| 5 — chốt hợp đồng và đo ROS | Ghi rõ các quyết định cần có trước khi lưu snapshot `/map` thật; bổ sung quy trình đọc graph/topic, TF, HTTP và WebSocket trên máy ROS; tách test rosbridge chủ động khỏi runtime điều khiển. | Kiểm tra ROS graph cục bộ, test rosbridge giả xác nhận không thao tác topic robot thật; chưa có publisher `/map` và `/odom` để đo máy ROS. |

## Quy tắc so sánh sau sửa

Đếm request, truy vấn và asset read theo cùng kịch bản trước/sau; so sánh output và các mã lỗi liên quan. Chạy lại lint, Node tests, build cả `mock`/`remote`, build thiếu mode, Python worker tests và Playwright nếu môi trường cho phép. Build time và RSS chỉ báo cáo như quan sát một lần; không gán lợi ích chắc chắn cho chênh lệch nhỏ.

Sau bước 0–2, trên môi trường cho phép bind loopback, backend unit tests đạt **36/36**, Node tests trong `docs/test/` đạt **206/206**, và bộ Playwright browser đạt **67/67** trước chỉnh sửa nguồn live cuối cùng. Sau chỉnh sửa đó, 6/6 kịch bản Playwright liên quan Mapping và 3/3 probe trình duyệt đạt; frontend Node tests 5/5, Python worker 2/2 và lint đều đạt. Kết quả cuối sau bước 3–5 nằm ở cuối tài liệu. Các test này không đo đường truyền `/map` hoặc `/odom` trên robot thật. Hai dòng baseline bị `EPERM` ở trên đếm **file test** trong sandbox mặc định, không phải số assertion thất bại.

| Build sau bước 2 | Kết quả | So với baseline |
| --- | --- | --- |
| `remote` | JS chính 947.25 kB, gzip 287.62 kB; wall 0.91 s; RSS tối đa 637,068 KB | Bundle +0.42 kB, gzip +0.18 kB; một lượt đo build không cho thấy cải thiện chắc chắn về thời gian/RSS. |
| `mock` | JS chính 947.25 kB, gzip 287.62 kB; wall 0.92 s; RSS tối đa 639,520 KB | Bundle +0.43 kB, gzip +0.18 kB; một lượt đo build không cho thấy cải thiện chắc chắn về thời gian/RSS. |
| Thiếu `VITE_ROBOT_CLIENT` | Exit 1 ngay tại cấu hình Vite | Baseline exit 0 với bundle lỗi lúc tải. |

Tại cuối bước 2, chunk JS chính vẫn vượt 500 kB. Bước 3 bên dưới đo riêng việc chia chunk và giảm code tải ban đầu; thời gian build vẫn cần đo nhiều lượt trước khi gán lợi ích.

## Kết quả đo có thể lặp lại

| Kịch bản | Trước | Sau | Bằng chứng và giới hạn |
| --- | ---: | ---: | --- |
| `listMaps` với 3 map ready | 7 DB query, 6 asset read | 2 DB query, 6 asset read | Harness cùng dữ liệu; asset vẫn được kiểm size/hash, output và thứ tự giữ nguyên. Truy vấn batch đã chạy được trên PostgreSQL local với schema hiện tại. |
| `getSavedGrid` | 2 DB query, 3 asset read | 2 DB query, 2 asset read | Test so sánh toàn bộ snapshot. |
| `exportReadyMapBundle` | 2 DB query, 4 asset read | 2 DB query, 2 asset read | Test so sánh metadata và bytes của hai asset trong bundle. |
| ROS OccupancyGrid trùng revision, 512×512 ô | 3 lần `raw.count` | 0 lần `raw.count` | Test đếm lời gọi trực tiếp; validation và hash vẫn được thực hiện. Microbenchmark cục bộ 100 lượt cho median 6.40 → 4.98 ms; không suy rộng sang ROS thật. |
| Mở dropdown map khi catalog không đổi | `listMaps` +1, `getMapGrid` +1, `subscribeMapGrid` +1, raster mới +1 | `listMaps` +1, còn lại +0 | Probe Playwright với client mock; đây là số lần gọi phương thức, không phải phép đo HTTP production. |
| Hiển thị saved map trong 2.2–2.3 s | `getRosMap` +2 | +0 | Probe Playwright thay `getRosMap` bằng fake API để đếm calls. |
| Tab ẩn trong 2.2 s | `getRosMap` +2 | +0 | Cùng probe fake API; chuyển lại ROS/hiện tab gọi refresh ngay. |
| Mapping live `remote` | `useMapGrid(mapping)` có thể gọi `getMapGrid` và đăng ký stream, rồi render fallback khi `/map` chưa có | 0 grid read, 0 stream subscription; ROS read >0 | Probe trình duyệt đổi client mock sang chính sách `remote` để kiểm nhánh component; vẫn xem được saved map với 1 grid read và 1 subscription. Chưa đo backend/ROS production. |

Query list còn 2 lượt là một query metadata có thứ tự và một query batch lấy các asset ready. Việc đọc đủ 2 asset/map vẫn cần thiết để phát hiện asset bị thiếu hoặc sai hash. Bốn test backend mới kiểm thứ tự, giới hạn 4 map đọc đồng thời, asset thiếu, hash sai cùng kích thước, snapshot và export. Hai test Python kiểm bản đồ mới vẫn có counts/PNG và bản trùng không đếm ô nhưng vẫn từ chối dữ liệu sai.

Khi chọn map khác hoặc revision thay đổi, frontend vẫn lấy grid và đăng ký stream mới. Khi metadata cùng ID/revision đổi, store vẫn cập nhật; geometry mới được truyền xuống map viewer. Polling ROS được gọi lại ngay khi chọn lại nguồn ROS hoặc tab trở nên visible.

Với live `remote`, `frontend/src/pages/MappingPage.jsx` chọn `/api/ros-map`, không đăng ký `map-grid` cho ngữ cảnh live và hiển thị trạng thái chờ/lỗi nếu ROS chưa có lưới. Probe trình duyệt ở `frontend/test/navigationDataLoading.browser.js` kiểm nhánh chọn nguồn, việc chuyển sang saved map và quay lại live; lưu lượng HTTP/ROS production cần đo riêng trên hệ thống triển khai.

## Bước 3: chi phí tải trang

Trước bước này, build production gom cả `NavigationPage`, `MappingPage`, shell điều khiển và hai implementation client vào chunk ứng dụng chính. Trên `/login`, người dùng tải code của các màn hình được bảo vệ trước khi đăng nhập. `frontend/src/App.jsx` giờ tải shell và Navigation khi route cần chúng; `frontend/src/components/layout/ProtectedShell.jsx` giữ nguyên vị trí của hai coordinator và `AppShell` qua các lần chuyển route. `frontend/src/clients/index.js` chọn mode bằng nhánh tĩnh để Vite loại implementation không dùng trong build `remote` hoặc `mock`.

Một thử nghiệm chia chunk cả `MappingPage` đã bị loại sau khi mô phỏng tải chunk chậm 2,5 giây: khi người dùng đang giữ lệnh lái và chuyển từ Navigation sang Mapping, lệnh mock 0,3 m/s còn tồn tại hơn 1,2 giây vì Navigation chưa unmount. Giữ `MappingPage` tải sẵn để đích route render ngay và kích hoạt cleanup điều khiển; test độ trễ chunk kiểm riêng bất biến này. Đây là lý do an toàn được xác nhận bằng Playwright, không phải suy đoán từ bundle.

Đơn vị đo dưới đây là tổng byte JavaScript response trong Network của Chromium khi tải `/login` từ bản `vite preview` production với cache trống; số request có thể tăng vì code được chia chunk. Chưa có số liệu LCP/FCP trên máy người dùng hay mạng robot, nên chỉ kết luận giảm dữ liệu JS tải ban đầu. Video demo dưới `frontend/public/demo/` vẫn được đóng gói: backend có thể trả camera demo cho frontend `remote` theo `CAMERA_MEDIA_MODE=demo`, vì vậy chỉ dựa vào mode frontend để xóa asset sẽ đổi hành vi.

| Mode | Trước bước 3: JS `/login` | Sau bước 3: JS `/login` | Diễn giải |
| --- | ---: | ---: | --- |
| `remote` `/login` | 947.253 byte, 1 request | 730.872 byte, 3 request | Giảm 216.381 byte (22,8%); tổng gzip theo output Vite 287,62 → 225,96 kB. |
| `mock` `/login` | 947.251 byte, 1 request | 775.930 byte, 3 request | Giảm 171.321 byte (18,1%); tổng gzip 287,62 → 239,72 kB. |
| `mock` `/navigation` khi đã đăng nhập và reload trực tiếp | 947.251 byte, 1 request | 936.155 byte, 6 request | JS raw giảm 1,2%, nhưng gzip tăng khoảng 2,64 kB do chia chunk; đây là tradeoff cho route vận hành. |

Các bytes raw trong bảng là tổng `response.body()` JS từ `vite preview` production trong Chromium context mới; số gzip là tổng ước lượng theo output Vite, không phải Network transfer thực tế. Thời gian wall của một lượt đo biến động, nên chưa kết luận trang xuất hiện nhanh hơn. Bài test route kiểm `/mapping` và `/navigation` khi mở trực tiếp, camera/coordinator khi đổi trang, và lệnh vận tốc về zero dù mô phỏng tải chunk chậm. Hai kịch bản tải chậm đều đạt; tổng bộ browser sau khi thêm chúng là 69 test.

| Build production cuối bước 3 | Chunk JS chính | Chunk được tải riêng | Asset demo |
| --- | ---: | --- | --- |
| `remote` | 361,90 kB raw / 114,15 kB gzip | shared Mapping 368,37 kB; Navigation 125,22 kB; ProtectedShell 27,30 kB; control stop 7,82 kB | Hai MP4 tổng khoảng 1,65 MB vẫn được giữ. |
| `mock` | 361,86 kB raw / 114,12 kB gzip | shared Mapping 413,47 kB; Navigation 125,18 kB; ProtectedShell 27,29 kB; control stop 7,74 kB | Hai MP4 tương tự. |

Cả hai build production đạt. Tổng kích thước tất cả chunk JS `remote` khoảng 891,19 kB raw và `mock` khoảng 936,12 kB raw; đây là tổng artifact, không phải bytes của riêng một route. Chưa có phép đo CPU/render, cache hit, đường truyền hoặc Core Web Vitals trên máy vận hành. Bước này giảm tải JS ban đầu của trang đăng nhập; route Navigation đã xác thực có thêm request và không thể khẳng định tốc độ mở nhanh hơn từ số liệu hiện có.

## Bước 4: hot path `/map` theo profiler

`backend/src/ros/occupancy_map_worker.py` trước đây dựng `set(raw)` trên từng OccupancyGrid để phát hiện giá trị ngoài `[0,100]` và `-1` (byte 255). cProfile trên lưới tổng hợp 2048² ô chỉ ra phép dựng set và kiểm tra theo Python lặp lại cho mỗi message, kể cả revision trùng. Validation giờ dùng `bytes.translate(None, VALID_CELL_BYTES)` sau kiểm độ dài: phép quét chạy trong C và trả về bytes khác rỗng nếu gặp giá trị sai. Hash revision và kiểm geometry vẫn giữ nguyên; map trùng tiếp tục bỏ qua đếm ô và nén PNG như bước 0.

| Kịch bản A/B cùng input | Trước bước 4 | Sau bước 4 | Giới hạn |
| --- | ---: | ---: | --- |
| Map 2048² ô, dữ liệu giả gần ngẫu nhiên, revision mới; median 7 lượt | 742,07 ms/message | 674,81 ms/message | Giảm khoảng 9,1%; nén PNG vẫn chiếm phần lớn thời gian. |
| Cùng map, revision không đổi; median 7 lượt | 95,51 ms/message | 8,97 ms/message | Giảm khoảng 90,6%; không cần encode PNG hoặc đếm ô. |
| Map 1024² ô, revision mới; median 7 lượt | 191,82 ms/message | 170,13 ms/message | Đo cục bộ, chưa phản ánh DDS, IPC và trình duyệt. |
| Cùng map 1024², revision trùng; median 7 lượt | 24,59 ms/message | 2,85 ms/message | Cùng giới hạn trên. |

Profiler với lưới tổng hợp 2048² dễ nén đo tổng `encode_map` 95,11 → 49,11 ms; nhánh revision trùng 48,31 → 8,67 ms. Các giá trị trên là phép đo máy phát triển với dữ liệu tổng hợp, không phải tốc độ `/map` thật. Snapshot JSON và PNG trước/sau cho cùng input có SHA-256 giống nhau. Test `backend/test/test_occupancy_map_worker.py` kiểm tất cả byte hợp lệ 0–100/255, mọi byte sai 101–254, PNG/counts và nhánh revision trùng; Python unit **3/3** đạt.

## Bước 5: hợp đồng ROS và phép đo tại robot

Máy audit có ROS Jazzy nhưng ROS graph cục bộ khi đo chỉ có `/parameter_events` và `/rosout`, không có publisher `/map` hoặc `/odom`; rosbridge loopback `:9090` cũng chưa mở. Cấu hình `backend/.env` bật ROS map và khai báo URL rosbridge không chứng minh có đường dữ liệu đang chạy. Vì thế các số ở bước 3–4 không thay cho phép đo trên robot. [Quy trình kiểm chứng ROS](tools/ros-map/README.md) ghi lệnh chỉ đọc để kiểm type, QoS, frame, TF, tốc độ topic, freshness, CPU/RAM worker và request thực tế trong DevTools, gồm tab ẩn và saved view.

Trước khi cho `finish_mapping` lưu dữ liệu ROS, nhóm triển khai cần chốt nguồn và thời điểm chụp `/map`, giới hạn kích thước/định dạng saved grid, YAML từ geometry ROS và bằng chứng robot đã đứng yên. Code hiện tại không có đường raw cells từ worker `/map` tới persistence; `finish_mapping` lấy grid mock và dùng YAML fixture. Contract saved nhận tối đa 262.144 ô trong khi live worker nhận 12 triệu ô. Guard đứng yên hiện dựa vào motion source của mock adapter, chưa phải phép đo vận tốc vật lý. Không tự chuyển nguồn lưu khi chưa có hợp đồng và bài test trên ROS, vì có thể tạo bản đồ lịch sử sai hoặc xác nhận dừng không đúng.

Test `backend/test/rosStatus.live.test.mjs` được thu hẹp về đường `rosbridge → rosStatusService → robot.state`: nó phát test data vào namespace riêng `/hmi_ros_live_<pid>/...`, không dựng runtime điều khiển và không advertise/publish `/cmd_in`. Một rosbridge giả cục bộ đã kiểm 6/6 assertion và ghi **0 thao tác lên topic robot thật**; đây chỉ là kiểm tra cấu trúc/sự an toàn của test, không thay cho test với rosbridge ROS thật. Lệnh `test:ros-live` vẫn là phép thử **chủ động** trên topic riêng; các lệnh ROS CLI trong runbook là phép đọc thụ động.

## Cổng kiểm chứng cuối sau bước 3–5

| Kiểm tra | Kết quả trên máy phát triển | Mục đích |
| --- | --- | --- |
| `cd frontend && npm run lint -- --max-warnings=0` | Đạt, 0 cảnh báo | Chặn lỗi mã và import sau tách route. |
| `cd frontend && node --test test/*.mjs` | **5/5** | Mode build, map selection, pose và teleop. |
| `cd backend && npm run test:unit` | **36/36** | Persistence, ROS state/TF, map service và command. |
| `node --test docs/test/{clients,integration,schemas,state,utils}/*.test.js docs/test/{stage7,stage8}/*.test.mjs` | **206/206** | Hợp đồng và luồng tích hợp mock. |
| `python3 -B -m unittest discover -s backend/test -p 'test_*.py' -v` | **3/3** | Validation/PNG/revision của worker `/map`. |
| `VITE_ROBOT_CLIENT=mock node ../docs/test/scripts/run_browser_tests.mjs` từ `frontend` | **69/69** | Kịch bản trình duyệt, gồm hai ca chunk tải chậm và dừng lái. |
| `VITE_ROBOT_CLIENT=remote` và `mock` `npm run build` | Cả hai đạt | Artifact production cho từng mode. |
| ROS `/map`, `/odom` trên robot thật | Chưa đo: máy audit không có publisher | Cần chạy [quy trình đo trên máy ROS](tools/ros-map/README.md) với đúng ROS domain. |

Các test browser/Node dùng mock hoặc server cục bộ và không chứng minh được độ trễ DDS, TF, rosbridge, CPU worker hay dữ liệu saved từ robot thật. Trước và sau mỗi đợt tối ưu tiếp theo, đo cùng điều kiện gồm số lần publish `/map` mới/trùng, độ trễ `/odom`→`robot.state`, số request metadata/PNG khi live/saved/tab ẩn, JS tải theo route, CPU/RAM worker và thời gian build qua nhiều lượt. Giữ output PNG/grid và các trường hợp dừng/không có nguồn làm oracle hành vi.

## Giới hạn đã xác nhận để xử lý ở giai đoạn riêng

Luồng `finish_mapping` trên backend hiện lấy snapshot qua `adapter.getMappingGrid` (`backend/src/services/mappingService.js:222`), trong khi runtime cấp `createMockRosAdapter` cho mapping service (`backend/src/runtime.js:114,178`). Asset `grid_json` vừa lưu vì thế mang nguồn `mock`, dù màn hình live `remote` đã hiển thị `/map`. Điều này không đổi trong bước giảm request và cần được phân biệt khi xem map lịch sử mới tạo. Muốn lưu chính bản đồ ROS phải thiết kế đường chụp revision `/map` tại thời điểm finish, định dạng asset và bài test chuyển nguồn; contract saved grid hiện giới hạn 262,144 ô (`packages/contracts/src/mapGrid.js:5`) còn worker live chấp nhận tối đa 12,000,000 ô (`backend/src/ros/occupancy_map_worker.py:22`). Kiểm chứng sau migration cần so revision/geometry/nội dung saved với `/map`, gồm trường hợp nguồn mất hoặc revision đổi trong lúc finish.

---

## Đợt 11–12/11/2026: working tree `/selected_map`

### Baseline và phương pháp

Branch `codex/combine-total`, HEAD `44635136268ebdbdf1495f1be735a6f841d2002a`. **Baseline gồm 26 modified + 7 untracked trước task**, không phải HEAD thuần. Snapshot 351 file/5,912,076 byte được chụp trước sửa cùng SHA-256, nằm ở `test-results/optimization-2026-11-11/baseline`. Metadata tóm tắt và số đo đầy đủ bàn giao trong [OPTIMIZATION_EVIDENCE.json](OPTIMIZATION_EVIDENCE.json); file xóa có [hash truy ngược](OPTIMIZATION_REMOVED_FILES.json). Tất cả 7 file untracked ban đầu và thay đổi trước đó được bảo toàn, một số được tối ưu tiếp có test.

Môi trường: Ubuntu/Linux `7.0.0-42-generic x86_64`, Intel Core Ultra 5 125U, 14 CPU logic, Node `22.23.3`, npm `10.9.9`, Python `3.12.3`. CPU frequency/scheduling không được pin; đây là số đo cục bộ warm-cache, không phải nghiệm thu robot hoặc network mount. Baseline code được copy riêng và liên kết các node_modules hiện có để chạy; contracts không đổi trong đợt này. Demo MP4 bị ignore trong Git được copy bổ sung vào snapshot trước browser tests (code snapshot giữ nguyên).

Map benchmark: 3 lượt xen kẽ trước/sau, mỗi lượt warmup rồi 7 samples, `node --expose-gc`, process riêng cho case. Catalog: 128 thư mục, YAML + P5 PGM 64×64; hash: 4000×3000/12 triệu cell, pixel `i % 256`, origin [-1.5,2.25], resolution0.05, trinary. SHA-256 trước/sau đều `0f2c78ce3f3ca48a055bcc281cba7dbb1a59df98dd26df1f6900757754f201bb`. Median dưới đây gộp 21 samples; RSS là median maxRSS của 3 process. Không tính tạo fixture vào thời gian xử lý nhưng RSS gồm fixture và runtime.

### Kết quả đo được

| Phép đo | Trước | Sau | Diễn giải |
| --- | ---: | ---: | --- |
| Catalog128, wall median | 40.64 ms | 31.70 ms | Giảm ~22%; tối đa4 map inspect đồng thời, không cache. |
| Catalog128, CPU median | 124.20 ms | 109.02 ms | CPU cộng các thread; không nhầm với wall. |
| Catalog128, maxRSS | 72,988 KiB | 73,404 KiB | Tăng nhỏ khi giữ các lượt đọc song song; không claim giảm RAM list. |
| Resolve/hash12M, wall median | 27.99 ms | 24.82 ms | ~11% trên fixture cục bộ này. |
| Resolve/hash12M, CPU median | 33.87 ms | 31.38 ms | Giữ output hash/geometry. |
| Resolve/hash12M, maxRSS | 107,424 KiB | 96,636 KiB | Raster transform bỏ đúng1 buffer12,000,000 B; RSS process giảm khoảng10.5 MiB. |
| Selection observed, 15 s visible | 15 requests | 3 requests | Giảm80%; metadata live vẫn15 requests và PNG1 lần, không nhận lại tối ưu metadata đã có. |
| Selection observed, 6 s hidden | 6 requests | 0 requests | ROS metadata0 cả trước/sau. Focus/visible kiểm lại ngay. |
| NavigationPage invocations trong probe40 telemetry updates | 96 | 0 | CDP precise coverage trong React DEV/StrictMode, có thêm mock heartbeat; không diễn giải thành FPS/production render count. Children pose/status vẫn cập nhật. |
| SQL list8maps (fake pool) | 2queries /16asset reads | 2 /16 | Tối ưu baseline giữ nguyên; concurrency≤4. |
| SQL saved grid hoặc export1map | 2queries /2reads | 2 /2 | Giữ kiểm byte/hash; không có DB latency benchmark thật. |

Selection poll5 s chỉ cho trạng thái map selection đã observed. Giới hạn detection browser khác/mất ROS là khoảng5 s + HTTP; pose freshness/control lease/STOP vẫn chạy guard riêng. Không bỏ schema, debounce STOP hay kéo dài TTL điều khiển.

### Worker và telemetry: đo để quyết định giữ

Worker Python **không đổi source so với working tree baseline**. 12 triệu cells, 7 samples/case; `new`, duplicate cùng revision, và sau source-lost bằng reset skip_revision về None. Benchmark gọi encoder với rclpy imports stubbed; state machine mất publisher/cache-clear còn có rosMapService test riêng. Không chạy ROS node. Fixture noise seed42 phân bố các giá trị hợp lệ0–100/255, để tránh chỉ đo ảnh dễ nén.

| Worker fixture | New median trước→sau | Duplicate trước→sau | Sau source-lost trước→sau | RSS trước→sau |
| --- | --- | --- | --- | --- |
| Pattern4values, PNG base64 24,092 B | 157.28→142.99 ms | 29.88→27.78 ms | 146.23→142.01 ms | 47,472→47,736 KiB |
| Noise, PNG base64 13,422,796 B | 817.30→800.13 ms | 27.67→27.36 ms | 776.25→822.50 ms | 134,540→134,544 KiB |

Các dao động này **không phải cải tiến của đợt này**; cùng code và dữ liệu. Duplicate không tạo PNG/counts (0 output image bytes); nguồn mất rồi quay lại phải encode lại. Giữ validation, frame/quaternion/threshold, 8192 mỗi chiều/12M cells/12MiB PNG cap và hai QoS thay vì bỏ an toàn để tiết kiệm thêm vài ms.

Telemetry fixture ~484B, 10,000 operations ×7, median µs/operation:

| Stage | Trước | Sau |
| --- | ---: | ---: |
| structuredClone snapshot | 5.265 | 4.119 |
| RobotStateSchema.parse | 0.912 | 1.709 |
| JSON.stringify snapshot | 1.021 | 1.137 |
| Mock shared update +4listeners | 26.966 | 26.960 |
| Backend state update (schema+clones) +4listeners | 24.323 | 24.357 |

Không đổi những stage này; kết quả cho thấy chưa có lợi ích đủ rõ để bỏ validation/immutable boundaries. Mỗi socket vẫn serialize qua bounded queue, thứ tự transitions giữ nguyên. Real DB auth/session verification và tải nhiều browser cần đo riêng ở deployment nếu trở thành bottleneck.

### Bundle và build

Byte JS là union import closure trong manifest production: Login gồm entry+eager dependencies; Navigation gồm thêm ProtectedShell và NavigationPage. Đây là dung lượng JS chưa gzip cần tải cho route theo graph, không phải tổng HTTP transferred bytes thực tế. Giữ MappingPage eager vì lazy route từng trì hoãn joystick release. Assets demo cả2mode **1,645,706 B**, không đổi.

| Mode | Login JS trước→sau | Navigation/total JS trước→sau | Build median trước→sau |
| --- | --- | --- | --- |
| mock | 792,002→792,084 B | 959,545→960,105 B | 0.507→0.538 s |
| remote | 744,698→744,780 B | 912,400→912,947 B | 0.500→0.496 s |

Build3 lượt mỗi mode/stage, xen kẽ cùng môi trường. Không claim build nhanh hơn; runtime thêm polling/lifecycle guard làm JS tăng ~0.6KB. Code/asset unreachable trước đây đã bị tree-shake nên xóa51,540B khỏi repo không giảm từng đó bundle. Bỏ1 dependency simplify-js; giữ Emotion/@types/mock/demo/Zod theo [dependency audit](DEPENDENCY_AUDIT.md). Root lockfile rỗng đã bỏ, không tạo npm workspace.

### Kiểm chứng và các lần cần chạy lại

| Lệnh / cwd | Kết quả cuối |
| --- | --- |
| `npm run lint -- --max-warnings=0` / frontend | PASS; chỉ frontend src/tooling + shared src, không bao phủ backend/test scripts. |
| `node --test test/*.mjs` / frontend | 10/10 PASS, gồm late-WHEP session/track cleanup. |
| `npm run test:unit` / backend | 74/74 PASS; fake rosbridge/API, auth/CSRF/session, map/extensions/hash. Có oracle thực JS↔Python cho geometry/UTF-8 frame. |
| `node --test docs/test/clients/*.test.js docs/test/integration/*.test.js docs/test/schemas/*.test.js docs/test/state/*.test.js docs/test/utils/*.test.js docs/test/stage7/*.test.mjs docs/test/stage8/*.test.mjs` / root | 216/216 PASS. |
| `python3 -B -m unittest discover -s backend/test -p 'test_*.py' -v` / root | 3/3 PASS. |
| `VITE_ROBOT_CLIENT=mock npm run build` và `VITE_ROBOT_CLIENT=remote npm run build` / frontend (thêm outDir/manifest riêng) | Cả2mode PASS qua các lượt đo. |
| `VITE_ROBOT_CLIENT=mock node ../docs/test/scripts/run_browser_tests.mjs` / frontend | Đã chạy84 kịch bản:83 PASS,1 lỗi môi trường504 Outdated Optimize Dep. Chạy lại suite combine riêng:4/4 PASS; tất cả84 kịch bản đã có kết quả đạt. Không tuyên bố một full run84/84 sạch. |
| `node --test test/navigationDataLoading.browser.js` / frontend, Vite mock/test controls | 3/3 PASS sau cập nhật assertion thông báo đã lỗi thời từ baseline. |
| Clean `npm ci --offline --no-audit --no-fund` 4 package trong thư mục riêng | 4/4 PASS; native argon2 hash/verify + imports contracts qua local links PASS. |
| `bash -n tools/run_hmi_lan.sh tools/run_rosbridge.sh tools/ros-camera/*.sh`; Python AST parse; `git diff --check` | PASS. |

Baseline full Playwright trước sửa83/83 PASS. Full after84 gồm regression mới polling hidden/focus/late reply; giữ các test nhiều browser/superseded, map deleted/ROS fail, frame/TF, Start/Stop/recovery, joystick release, lazy-route safety, camera switch/logout. Lỗi504 có bằng chứng trace ở dependency `zustand_react_shallow.js` với statusText **Outdated Optimize Dep** khi hai Vite roots dùng node_modules cache chung. Dừng server benchmark và chạy lại suite lỗi đạt; probe tiếp theo dùng cacheDir riêng. Không sửa product/test để bỏ qua504. Lượt mở baseline thiếu demo assets được khắc phục bằng copy video generated từ nguồn hiện có. Lượt unit trong sandbox không có socket phù hợp thất bại; chạy với quyền loopback đạt, không dùng ROS thật.

Probe Mapping thứ3 ban đầu fail cả **baseline và after** ở locator thông báo cũ; source baseline đã chuyển sang chờ `/map` của chính phiên SLAM. Chỉ cập nhật hai assertion text thành thông báo hiện hành, giữ kiểm getMapGrid/subscribeMapGrid=0 trong remote live và =1 khi mở saved history. Không thay implementation Mapping để làm probe đạt.

Không có script typecheck; không báo typecheck/backend lint PASS. Không chạy database destructive tests, migrations, full runtime cấu hình robot hoặc gửi cmd_in thật. PostgreSQL migration001–003 byte-identical với working-tree baseline. Auth tests dùng memory/session doubles và fake pool, không chứng minh server PostgreSQL người dùng hoặc máy mới đã chạy đúng.

### Tái tạo số đo

Dùng Node theo `.nvmrc`, từ root:

```bash
node --expose-gc docs/test/scripts/benchmark_optimization.mjs . catalog
node --expose-gc docs/test/scripts/benchmark_optimization.mjs . hash
node --expose-gc docs/test/scripts/benchmark_optimization.mjs . telemetry
python3 -B docs/test/scripts/benchmark_occupancy.py . patterned
python3 -B docs/test/scripts/benchmark_occupancy.py . noise
python3 docs/test/scripts/dependency_inventory.py
```

Để đo before, thay dấu `.` bằng đường snapshot có dependencies đúng layout. Node benchmark không load backend config hay khởi tạo runtime/robot; Python dùng stub rclpy. Browser request/render probe yêu cầu **Vite mock** với test controls, chạy `HMI_TEST_BASE_URL=http://127.0.0.1:4173 node docs/test/scripts/benchmark_navigation.mjs`. Không mở hai Vite khác root chung cacheDir. Giữ browser tests và measurements tuần tự khi cần so thời gian. Raw logs/trace nằm trong test-results ignored; JSON evidence và báo cáo root không bị ignore và cần đưa vào commit bàn giao.

Triển khai: cập nhật source/dependencies theo quickstart, build lại và khởi động lại dịch vụ vào thời điểm vận hành phù hợp; **không có migration mới**. Filesystem robot, users, session, mapping_sessions/jobs/history giữ nguyên. Robot hiện còn thiếu loader `/selected_map`; ACK có ID, ROS/TF/hardware, network mount và camera LAN/ICE là những phần chưa nghiệm thu, có bước tiếp theo cụ thể trong [audit](CODEBASE_OPTIMIZATION_AUDIT.md).
