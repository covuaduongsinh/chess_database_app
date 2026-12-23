# Kế hoạch: Đưa đầy đủ tính năng lên bản chạy trên trình duyệt (Web Player - NET-09)

> **For agentic workers:** thực hiện theo từng giai đoạn, mỗi giai đoạn phải
> qua hết các bước kiểm chứng ở cuối giai đoạn trước khi sang giai đoạn sau.
> Tính năng gọi theo ID trong [`docs/feature-catalog.md`](../feature-catalog.md).

**Ngày lập:** 2026-12-19
**Trạng thái xuất phát:** triển khai tại `https://chessdb.dsc.edu.vn`
(container `chess-server-app`, dữ liệu `/home/chess-server/data`, mã nguồn
dựng trên VPS tại `/home/chess-server/src`), nhánh `main`, có một phần việc
đang làm dở trên `server/admin/` (chưa commit).

**Mục tiêu:** người dùng chỉ cần trình duyệt là duyệt cơ sở dữ liệu, xem lại
ván, phân tích bằng engine, tra cứu cây khai cuộc, chơi thử/biến, tìm kiếm,
ghi chú và quản lý cơ sở dữ liệu của mình — ngang với ứng dụng desktop ở
những phần không đòi hỏi tài nguyên cục bộ.

---

## 1. Đánh giá hiện trạng (đối chiếu mã nguồn, 2026-12-19)

### 1.1 Đã có và chạy được trên web (qua giao diện admin hiện tại)

| Tính năng | ID | Ghi chú |
|---|---|---|
| Đăng nhập, phiên, CSRF, đổi mật khẩu, email, token API | NET-03 | `server/src/routes/account.rs` |
| Quản trị người dùng, lời mời, link đặt lại mật khẩu | NET-03 | `Users.svelte`, `Invites.svelte` |
| Quản trị CSDL: danh sách, khóa quota, xóa | DB-02 | `Databases.svelte` (chỉ admin) |
| Import từ thư mục server (`/data/import`) | IO-01, IO-03 | `Import.svelte`; `.pgn`, `.cbh` |
| Xuất PGN cả CSDL | IO-02 | `GET /api/databases/{id}/export.pgn` |
| TWIC, sao lưu, tiến trình nền, đĩa, nhật ký kiểm toán | NET-06, INF-01 | các trang admin |
| Tìm kiếm đầu ván (nhiều tiêu chí), sắp xếp, phân trang, tìm thế cờ `fen=` | SRCH-01/03 | API `GET /api/databases/{id}/games` |
| Tìm kiếm nhiều CSDL cùng lúc | SRCH-13 | API `GET /api/search?db=…` / `all=true` |
| Chi tiết ván: đầu ván, PGN, cây nước đi (biến, chú thích, NAG, đồng hồ, eval) | GAME-01/02/05/06/08/12 | API `GET /api/databases/{id}/games/{game}` |
| Cây khai cuộc theo thế cờ + ván tiêu biểu | OPEN-01/14 | API `GET /api/databases/{id}/tree?fen=` |
| Dòng chính + các dòng hay gặp | OPEN-14 | API `GET /api/databases/{id}/lines?fen=` |
| Xóa mềm/khôi phục ván, dò trùng lặp, nén CSDL | DB-06/08 | API `/deleted`, `/duplicates`, `/compact` |

### 1.2 Có nhưng chưa hoàn chỉnh hoặc sai lệch (cần sửa trước)

| Vấn đề | Bằng chứng | Ảnh hưởng |
|---|---|---|
| **Engine là giả** — `runEvaluation()` chỉ cộng điểm quân cờ bằng chess.js rồi ghi `Depth: 12`, mũi tên là nước đi hợp lệ đầu tiên | `server/admin/src/pages/DatabaseView.svelte:168-200` | Sai lệch nghiêm trọng về chất lượng; cần thay bằng Stockfish WASM thật |
| Kiểu dữ liệu `ReferenceTree`/`ReferenceMove` sai so với API (`moves[].row`, `topGames`, `total`, `hot`, `best`) | `types.ts` cuối file vs `server/src/wire.rs:1072-1113` | Bảng cây khai cuộc hiện `undefined`/không hiển thị đúng |
| Danh sách ván chỉ lọc `text=`; chưa dùng các tiêu chí đầu ván, `sort`, `desc`, `fen`, chưa xử lý phản hồi `kind: "job"` | `DatabaseView.svelte:48-66`, `api.ts:160-168` | Người dùng không lọc/sắp xếp/tìm thế cờ được; CSDL lớn có thể treo ở trạng thái chờ job |
| Không hiển thị biến/chú thích/NAG/đồng hồ/eval dù API đã trả (`notation`) | `DatabaseView.svelte:76-109` dùng `pgn` qua chess.js | Mất toàn bộ ngữ cảnh ván đấu |
| Bàn cờ chỉ xem, không kéo quân, không chơi thử biến, không phong cấp | `Board.svelte:14` (`interactive = false`), `DatabaseView.svelte:343` | Không phân tích được |
| Bàn cờ có thể thiếu CSS quân (main.ts đã import `chessground.cburnett.css` — cần kiểm chứng thực tế) | `main.ts` | Cần chụp màn hình kiểm chứng |
| `DatabaseView` mở trận với FEN khởi đầu cố định sau `1.e4` thay vì thế cờ chuẩn | `DatabaseView.svelte:31` | Hiển thị sai khi chưa chọn ván |
| Trang `Databases` gọi `api.allDatabases()` (chỉ admin); người dùng thường nhận 403 | `Databases.svelte:22` vs `App.svelte:36` | Vai trò người chơi (NET-09) chưa dùng được |
| Không có chỗ để engine/wasm trong CSP và kiểu MIME `.wasm` | `server/src/lib.rs:120`, `server/src/ui.rs:18` | Bị trình duyệt chặn khi thêm Stockfish WASM |
| Người dùng thường chưa có mục mặc định hợp lý khi vào `#/` | `App.svelte:53-57` | Mở ra trang Account thay vì Danh sách CSDL |

### 1.3 Chưa có trên web (khoảng trống so với desktop)

| Nhóm | Tính năng còn thiếu | Ghi chú kỹ thuật |
|---|---|---|
| Xem & phân tích | Bàn cờ tương tác, chơi thử biến; Engine UCI thật (MultiPV, độ sâu, WDL, mũi tên nước tốt); thanh đánh giá; đồ thị eval; kiểm tra sai lầm (blunder check), độ chính xác/ACPL | Chạy Stockfish WASM phía client (không dùng CPU server) |
| Ghi chú & sửa ván | Lưu biến/chú thích/NAG vào ván; thêm/xóa/sửa ván; đổi đầu ván; tải PGN lên từ trình duyệt | **Server chưa có API ghi ván** (chỉ đọc) — phải bổ sung |
| Quản lý CSDL của người dùng | Tạo/đổi tên/xóa, chia sẻ, chuyển quyền sở hữu, quota cho user thường; tải PGN lên | API đã có, giao diện chưa có |
| Khai cuộc | Cây khai cuộc tương tác thật, dòng chính, ván tiêu biểu, dán dòng engine thành biến (ENG-05) | Dùng `/tree`, `/lines` |
| Tìm kiếm | Khung tìm kiếm đầy đủ tiêu chí + tìm theo thế cờ + tìm nhiều CSDL | API đã có |
| Chơi với máy | Chơi với Stockfish (có giới hạn trình độ), chọn thế cờ bắt đầu, lưu ván đã chơi | Dùng worker engine sẵn có |
| Phân tích hàng loạt | Batch blunder check cả CSDL | Về sau; cần hàng đợi phía client hoặc job server |
| Huấn luyện | Bài tập chiến thuật, đoán nước đi, kho khai cuộc cá nhân | Giai đoạn sau |
| Desktop-only giữ nguyên | Ví dụ: mở file cục bộ, xuất ảnh bàn cờ, cài engine UCI ngoài | Không bắt buộc cho web |

---

## 2. Nguyên tắc thiết kế

1. **Engine chạy phía client** bằng Stockfish WASM (single-thread, không cần
   SharedArrayBuffer/COOP-COEP), đóng gói tĩnh trong `server/admin/public/engine/`.
   Không tốn CPU/RAM VPS, hoạt động sau mọi reverse proxy.
2. **Không lặp lại giao diện desktop**; tận dụng đúng các DTO/API đã có
   (`wire.rs`), chỉ thêm API mới khi thật sự thiếu (ghi ván, upload PGN).
3. **Trung thực với người dùng**: không hiển thị điểm "engine" giả; nếu
   engine chưa nạp được thì nói rõ lỗi.
4. **CSP nghiêm ngặt**: chỉ thêm `'wasm-unsafe-eval'` và `worker-src 'self'`
   cho Stockfish WASM; không nới `script-src` sang `'unsafe-inline'`.
5. Mọi thay đổi đọc/ghi vẫn đi qua `access::require` phía server.
6. GPL-3.0: Stockfish 19 (GPL-3.0) phát hành kèm `Copying.txt`; tương thích
   với giấy phép dự án.
7. Kiểm chứng từng giai đoạn bằng `cargo fmt/clippy/test`, `npm run check`,
   `npm run build`, `npm test` (admin + workspace), và kiểm tra thực tế trên
   trình duyệt headless.

---

## 3. Các giai đoạn triển khai

### Giai đoạn 0 — Dọn nền tảng (bắt buộc trước mọi thứ) — **xong & đã deploy 2026-12-20**

- [x] Bổ sung CSP: `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`;
      `ui.rs` trả `application/wasm` cho file `.wasm`.
- [x] Đóng gói Stockfish 19 lite single-thread (`stockfish-19-lite-single.js`
      + `.wasm` + `Copying.txt` + README nguồn/phiên bản) vào
      `server/admin/public/engine/` để Vite copy vào `dist/engine/`.
- [x] `lib/engine.ts`: lớp UCI qua Web Worker (uci/isready/setoption
      MultiPV/position/go depth/stop; parse `info`, `bestmove`, WDL).
- [x] `lib/chess.ts`: dựng cây nước đi từ `NotationDto` (biến lồng nhau),
      tính FEN theo đường đi, chuyển UCI→SAN cho PV, chọn nước hợp lệ/phong cấp.
- [x] Sửa `types.ts`/`api.ts` cho khớp `wire.rs`; thêm `databaseInfo`,
      `databaseLines`, `search`, `job`, tham số `GamesQuery` đầy đủ.
- [x] `Board.svelte`: cờ tương tác đầy đủ (dests, phong cấp, mũi tên engine +
      mũi tên/chấm màu từ chú thích `[%cal]/[%csl]` nếu có, lật bàn, check,
      last move, hỗ trợ `viewOnly`).
- [x] `Databases.svelte` phân biệt vai trò admin/người dùng thường; mặc định
      người dùng thường vào Danh sách CSDL.
- [x] Kiểm chứng: `cargo test -p chess-server`, `npm run check && npm run build
      && npm test`, thử tải Stockfish trong trình duyệt headless, deploy VPS.
      (Đã qua 2026-12-20: `npm run check` 0 lỗi, `npm test` 13/13, `npm run
      build`, `cargo fmt --check`, `cargo clippy -D warnings`, smoke test
      headless cục bộ và trên bản live: engine Stockfish 19 Lite WASM cho điểm
      thật ở độ sâu 16, PV đầy đủ, phát cả dòng vào biến; CSP/WASM MIME đúng.
      VPS đã build image mới `ba33b7d807b0`, container healthy.
      `cargo test --workspace`: mọi suite đạt, trừ 1 test có sẵn
      `permissions::access_is_checked_again_once_an_upload_is_in` báo "the
      upload never started" trên Windows — không liên quan CSP/WASM.)

### Giai đoạn 1 — Web Player cốt lõi (NET-09) — **xong & đã deploy 2026-12-20**

- [x] `GameList.svelte`: lọc đầy đủ tiêu chí đầu ván (text, trắng/đen, bỏ qua
      màu, giải, nơi, người chú thích, năm, khoảng ECO, kết quả, Elo min/max/
      chế độ, số nước min/max, chỉ ván có chú thích, kể cả ván đã xóa, thế cờ
      `fen`), sắp xếp theo cột (bấm tiêu đề, đảo chiều), đổi cỡ trang, phân
      trang, chờ job danh sách/vị trí nếu API trả `kind: "job"`.
- [x] `GameViewer.svelte`:
  - Bàn cờ + điều hướng phím (←/→/Home/End), danh sách nước đi đầy đủ
    biến lồng nhau, chú thích, NAG (ký hiệu ⩲/±/??/!…), đồng hồ, eval nếu có.
  - Chơi thử biến trên bàn cờ (thêm fans/tree tạm trong bộ nhớ), phong cấp.
  - Lật bàn, sao chép FEN/PGN, tải PGN ván đang xem.
  - "Tìm vị trí này trong CSDL" → mở danh sách ván có `fen=`.
- [x] `ReferencePanel.svelte`: cây khai cuộc (`/tree`) với tên khai cuộc, tổng
  số ván, bảng nước đi (số ván, trắng/hòa/đen, điểm %, Elo TB, năm gần nhất,
  Hot), bấm nước để đi trên bàn; tab "Ván tiêu biểu" top games; nút/khung
  "Dòng chính & các dòng" (`/lines`, chờ job nếu cần), bấm vào dòng để diễn.
- [x] `EnginePanel.svelte`: bật/tắt engine, độ sâu, MultiPV, tự phân tích theo
  thế cờ, thanh điểm trắng/đen, danh sách PV (điểm/mate, WDL nếu có), mũi tên
  nước tốt, bấm PV để đi nước đầu; hiển thị nodes/nps/depth; báo trạng thái
  đang tính/lỗi; nút "▶ line" chép cả dòng engine vào biến tạm của ván (ENG-05).
- [x] Trang người dùng thường xem được CSDL được chia sẻ/công khai
      (`GET /api/databases` trả cả CSDL được chia sẻ với người dùng).
- [x] Kiểm chứng + deploy VPS + hướng dẫn sử dụng ngắn (mục 5 trong kế hoạch
      này).

### Giai đoạn 2 — Ghi & quản lý CSDL của người dùng

- [x] API server mới (qua `access::require` đúng quyền):
  - `POST /api/databases/{id}/games` — thêm ván từ PGN (váp 1 ván hoặc nhiều
    ván; kiểm tra quota; trả `{job}` hoặc id ván).
  - `PUT /api/databases/{id}/games/{game}` — ghi đè ván đã sửa (kiểm tra
    `idEpoch`/xung đột; chạy trong job/khóa ghi; cập nhật chỉ mục vị trí).
  - `DELETE /api/databases/{id}/games/{game}` (hoặc dùng xóa mềm đã có).
  - Cân nhắc `POST /api/databases/{id}/import` từ trình duyệt (đã có upload!).
  > Đã làm: `POST /api/databases/{id}/games` và `PUT /api/databases/{id}/games/{game}`
  > trả `202 {job, game, count}` (job nền giữ writer slot, kiểm tra lại
  > `idEpoch`, chạy theo quota, cập nhật chỉ mục vị trí); xóa mềm/khôi phục
  > dùng route `/deleted` đã có; upload PGN dùng route import đã có.
- [x] Giao diện: sửa ván (thêm/xóa/chèn biến, chú thích, NAG, mũi tên màu),
  lưu & thông báo lỗi; sửa đầu ván; thêm ván mới; tải PGN lên trình duyệt;
  tạo/đổi tên/xóa/chia sẻ/chuyển CSDL; khung tìm kiếm nhiều CSDL
  (`/api/search`).
- [x] Kiểm chứng: unit + integration test Rust cho API ghi, test UI, deploy.
  > `server/tests/games_write.rs` 2/2, `admin` test 16/16, smoke headless
  > Phase 2 đạt (tạo CSDL, tạo/sửa/xóa mềm/khôi phục ván, chú thích/NAG/mũi
  > tên, import PGN, đổi tên/chia sẻ/chuyển CSDL, tìm nhiều CSDL, mở ván từ
  > kết quả, xóa CSDL; không vi phạm CSP). Ghi chú: smoke dùng
  > `Page.navigate` sau khi tạo CSDL bằng dialog vì Chrome headless (có
  > extension Kaspersky) treo fetch khi đổi hash ngay sau đó; đổi hash từ
  > trang khác hoạt động bình thường.

### Giai đoạn 3 — Phân tích nâng cao & chơi với máy

- [x] Blunder check cả ván bằng engine client: eval từng nước, phân loại
  sai lầm, ACPL/accuracy từng bên, đồ thị eval bấm được (ANL-01/04/06).
- [x] Chơi với máy: chọn độ sâu/giới hạn Elo (`UCI_Elo`), chọn bên, chọn thế
  cờ bắt đầu, lưu ván đã chơi vào CSDL (PLAY-01/02/09/11).
- [x] Kiểm chứng + deploy.
  > Local: `admin` test 24/24, `npm run check` 0 lỗi, `npm run build`;
  > smoke headless Phase 3 đạt (blunder check depth 6: 8 vị trí/7 nước, phân
  > loại `?? Blunder` cho Nf6 + better line, đồ thị 8 điểm + bấm nhảy nước,
  > "Mark moves in game" ghi eval/NAG 4/comment `Better:` rồi Save; Play from
  > here mang FEN + bên đen; chơi với máy depth 4 Elo 1320, engine trả lời,
  > Resign tự lưu ván với header/result/blackElo; ván bắt đầu từ FEN lưu
  > `startFen`; mặc định tạo "My games" và lưu; CSP/console sạch).
  > Live `https://chessdb.dsc.edu.vn` (build image `bcfeb8344890`, container
  > healthy, asset `index-DvNNKzE1.js`/`index-BcFmBog1.css`, CSP đúng): smoke
  > hostless Phase 3 đạt (blunder check, mark + save, Play from here, chơi
  > depth 4 Elo 1320 + Resign tự lưu vào CSDL smoke, ván FEN lưu `startFen`);
  > sau dọn sạch còn đúng 5 CSDL thật và user `admin`. Lưu ý: lần chạy live
  > đầu tiên script chưa chờ danh sách CSDL nạp xong trong select "Save to"
  > nên rơi về "My games" (đã xóa CSDL đó ngay); script đã sửa chờ option
  > trước khi chọn, chạy lại đạt. Log CSP `style-src-elem inline` + console
  > trên live là của extension Kaspersky (`gc.kis.v2.scr.kaspersky-labs.com`),
  > không phải mã ứng dụng (local không có).

### Giai đoạn 4 — Khai cuộc, tìm kiếm & huấn luyện (chọn lọc)

- [x] Khung tìm kiếm nâng cao dùng hết tiêu chí + lưu tìm kiếm; tìm nhiều CSDL
  (SRCH-01/12/13).
  > SRCH-01/13 đã có từ giai đoạn 1. SRCH-12 saved searches xong trong mã
  > nguồn 2026-12-23: metadata store schema v3 bảng `saved_searches` (per-user,
  > tên duy nhất không phân biệt hoa/thường), API `GET/POST /api/searches`,
  > `DELETE /api/searches/{id}` (chuẩn hóa bỏ paging, kiểm tra `all` hoặc danh
  > sách id CSDL tối đa 64, ≤16 KiB, không ghi tiêu chí vào audit log), panel
  > *Saved searches* trên trang Search (Save/Apply/Delete, báo lỗi trùng tên,
  > CSDL không còn quyền). Đã chạy `cargo test -p chess-server` (trừ test
  > `permissions` lỗi sẵn trên Windows), `cargo clippy`, `server/admin` check +
  > test 24/24 + build, và smoke headless UI local đạt (CSP/console sạch).
  > Đã deploy live 2026-12-23 (image build mới, asset
  > `index-CXe6GfUc.js`/`index-bVIPNZfU.css`, health ok); smoke headless live
  > đạt (lưu/trùng/tên/Apply/Delete saved search; lưu dòng repertoire, 5 ★
  > notation, ★ mine cột e4, Play tới 3.Bb5+, novelty N đúng + predecessors;
  > Delete sạch highlight/API; CSP chỉ còn `style-src-elem inline` do
  > Kaspersky inject, không lỗi console/network). Sau smoke live còn đúng 5
  > CSDL thật, user `admin`, 0 saved search, 0 repertoire.
- [x] Kho nước đi cá nhân / kho khai cuộc (OPEN-05) + dò nước mới (OPEN-10).
  > OPEN-10 xong trong mã nguồn 2026-12-23: panel **Novelty check** trong
  > GameViewer (`NoveltyPanel.svelte`) duyệt từng nước dòng chính, hỏi
  > `/tree?fen=` của CSDL tham chiếu chọn được, đánh dấu **N** nếu nước chưa
  > từng được chơi ở thế cờ đó, hiện số ván tham chiếu và top ván tiền nhiệm;
  > cảnh báo khi index chưa đủ/đang cập nhật/quá `maxPly`; bấm nước để nhảy
  > tới thế sau nước đó. Không cần API mới.
  > OPEN-05 xong trong mã nguồn 2026-12-23: metadata store schema v4 bảng
  > `repertoire_lines` (per-user, cascade khi xóa user), API
  > `GET/POST /api/repertoire`, `DELETE /api/repertoire/{id}` (kiểm tra tên,
  > 1–1000 nước UCI hợp lệ từ FEN bắt đầu, màu khớp bên đi, chuẩn hóa chữ
  > thường, không ghi audit log), panel **My repertoire** trong GameViewer
  > (lưu dòng chính theo tên + màu, danh sách Play/Delete), highlight ★ trên
  > notation và badge **★ mine** trong ReferencePanel; test Rust unit +
  > integration `server/tests/repertoire.rs` + migration v3→v4. Đã chạy
  > `server/admin` check + test 24/24 + build, `cargo clippy`, smoke headless
  > UI local đạt (lưu Ruy Lopez, 5 sao notation, ★ mine cột e4, Play nhảy tới
  > 3.Bb5, Delete xóa sạch highlight + API, CSP/console/network sạch).
- [x] Bài tập chiến thuật, đoán nước đi (TRN-01/03) nếu cần.
  > TRN-03 Guess the move xong trong mã nguồn 2026-12-23:
  > `components/GuessTrainer.svelte` — chọn CSDL/ván/bên đoán trên trang
  > **Train** (`#/train`), khớp nước ván +2 điểm, Reveal 0 điểm, Continue
  > chạy nước đối thủ; lưu lịch sử 8 phiên vào localStorage
  > `chess.train.guess.v1`. TRN-01 Tactics trainer xong trong mã nguồn:
  > `components/TacticsTrainer.svelte` — sinh puzzle từ thế cờ ngẫu nhiên
  > trong ván của CSDL, Stockfish WASM depth 8–16 tìm best move/PV/eval,
  > người dùng đi nước trên bàn (có phong cấp), đúng = solved, sai/Show
  > answer hiện mũi tên + best line; lưu attempted/solved/streak/bestStreak
  > và lịch sử vào `chess.train.tactics.v1`. Ghi rõ giới hạn: puzzle sinh từ
  > ván người dùng, chưa có thư viện Lichess/themes/rating. Không thêm API
  > server; mọi tính toán chạy trong trình duyệt.
- [x] Batch blunder check chạy client hoặc job server có kiểm soát tải.
  > ANL-03 xong trong mã nguồn 2026-12-23: `lib/review.ts` (`analyzeLine`
  > dùng lại blunder check) + `components/BatchAnalysis.svelte` — lọc
  > White/Black/Event/Result, Max games 10–200, Depth 6–16; gọi
  > `analyzeLine` từng ván, lưu queue + kết quả theo CSDL vào
  > `chess.train.batch.v1.<dbId>`; **Pause** giữ queue để **Resume** (kể cả
  > sau reload), **Cancel batch** bỏ queue nhưng giữ kết quả, **Clear
  > results** xóa cả hai; bảng accuracy/ACPL/blunders + depth + link về
  > game viewer. Không dùng CPU server, không thêm API mới.
  > Kiểm chứng local: `server/admin` svelte-check 0 lỗi/0 cảnh báo, `npm
  > test` 26/26 (thêm 2 test `reviewFens`), `npm run build` đạt; smoke
  > headless Chrome riêng đạt cả 3 tab (Guess e4 +2 → Continue 1...e5 →
  > Reveal Nf3; Tactics depth 8, Show answer + best line + localStorage;
  > Batch depth 6, Pause giữ queue, Resume xong 2 ván, link đúng, reload
  > khôi phục kết quả; CSP/console/network sạch).
  > Đã deploy live 2026-12-23 (image build mới, asset
  > `index-UWyOUV0G.js`/`index-SXntoY3e.css`, container healthy, health ok);
  > smoke headless live đạt cả 3 tab (Guess e4 +2 → Continue 1...e5 → Reveal;
  > Tactics depth 8, Show answer + best line + localStorage; Batch depth 6,
  > Pause giữ queue, Resume xong 2 ván, link đúng, sau reload chọn lại CSDL
  > thấy 2 kết quả; CSP chỉ còn `style-src-elem inline` do Kaspersky inject,
  > không lỗi console app/network). Sau smoke live còn đúng 5 CSDL thật, user
  > `admin`, 0 saved search, 0 repertoire.

---

## 5. Hướng dẫn sử dụng nhanh (bản web)

- **Vào trang:** `https://chessdb.dsc.edu.vn` — admin thấy menu quản trị; người
  dùng thường vào thẳng **Databases**.
- **Xem ván:** mở một CSDL → bấm vào dòng ván. Bàn cờ cho kéo/click đi quân;
  ←/→/Home/End để lùi/tiến; **Flip** lật bàn; chơi nước ngoài ván sẽ thành
  biến tạm (in nghiêng, không lưu vào CSDL).
- **Tìm thế cờ:** đang xem ván, bấm **Search this position** — danh sách lọc
  theo FEN, có nút *clear* để bỏ lọc. Ngoài ra mở **Filters** để lọc đầu ván,
  Elo, ECO, số nước, ván đã xóa…
- **Lưu tìm kiếm / tìm nhiều CSDL:** mở trang **Search** (`#/search`), chọn
  các CSDL (hoặc *All my readable databases*), điền tiêu chí rồi đặt tên và
  bấm **Save search** để lưu vào *Saved searches*. Sau này bấm **Apply** để
  khôi phục tiêu chí và chạy lại tìm kiếm, hoặc **Delete** để xóa. Tên không
  trùng nhau (không phân biệt hoa/thường); các CSDL không còn quyền đọc sẽ
  được bỏ qua và có ghi chú.
- **Phân tích:** bật **Enable Stockfish 19 Lite WASM** trong panel Engine;
  chọn Depth/MultiPV; điểm và PV là kết quả thật chạy trong trình duyệt. Bấm
  điểm để đi nước đầu, bấm **▶ line** để diễn cả dòng thành biến tạm.
- **Blunder check:** trong ván, panel **Blunder check** → chọn Depth → **Run
  blunder check**; xem accuracy/ACPL từng bên, đồ thị eval (bấm điểm hoặc
  dòng để nhảy nước), bảng nước đi kèm better line. **Mark moves in game**
  ghi eval/NAG/comment vào ván (bấm **Save changes** để lưu).
- **Chơi với máy:** menu **Play** — chọn màu, thế bắt đầu (chuẩn hoặc FEN),
  Depth, giới hạn Elo và nơi lưu ván (mặc định tạo CSDL private “My games”);
  **Resign** hoặc hết ván sẽ tự lưu. Trong ván có **Play from here** để mở
  thế cờ hiện tại sang trang Play.
- **Khai cuộc:** panel Reference hiện cây khai cuộc, tỉ lệ thắng/hòa/thua,
  ván tiêu biểu và các dòng hay gặp; bấm một nước/dòng để đi trên bàn.
- **Dò nước mới:** trong ván, panel **Novelty check** → chọn CSDL tham chiếu →
  **Check main line**; nước không có trong CSDL tham chiếu được đánh dấu **N**,
  kèm số ván đã đi tới thế cờ trước đó và các ván tiền nhiệm tiêu biểu.
- **Kho nước đi cá nhân:** trong ván, panel **My repertoire** → nhập tên, chọn
  màu, bấm **Save main line** để lưu dòng chính; nước thuộc kho có ★ trong
  notation và **★ mine** trong cây khai cuộc. Mỗi dòng có **Play** để phát lại
  trên bàn và **Delete** để xóa. Kho thuộc riêng từng người dùng.
- **Huấn luyện:** menu **Train** (`#/train`) có 3 tab:
  - *Guess the move*: chọn CSDL, ván, bên cần đoán rồi **Start training**;
    đi nước đúng như ván (+2 điểm) hoặc **Reveal move** (0 điểm), **Continue**
    để đối thủ đi tiếp. Điểm và lịch sử phiên lưu trong trình duyệt.
  - *Tactics trainer*: chọn CSDL và Depth → **New tactic**; tìm nước tốt nhất
    cho bên đang đi. Sai hoặc **Show answer** sẽ hiện mũi tên nước tốt nhất và
    dòng engine. Điểm/chuỗi thắng lưu trong trình duyệt (puzzle sinh từ chính
    ván trong CSDL của bạn, chưa có thư viện Lichess/theme/rating).
  - *Batch analysis*: chọn CSDL, bộ lọc, Max games và Depth → **Start batch**;
    xem thanh tiến độ, **Pause/Resume** (giữ hàng đợi kể cả sau khi tải lại
    trang), **Cancel batch** (bỏ hàng đợi, giữ kết quả), **Clear results**.
    Bảng kết quả có accuracy/ACPL/blunder từng bên, bấm tên ván để mở.
- **Tải dữ liệu:** **Export PGN** ở đầu trang CSDL tải toàn bộ; trong ván có
  **Copy FEN / Copy PGN / Download PGN**.
- **Tạo CSDL:** nút **New database** (chọn Private / Shared / Server-wide).

## 6. Kiểm chứng chung (định nghĩa "xong")

- `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`,
  `cargo test --workspace`.
- `cd server/admin && npm run check && npm run build && npm test`.
- Trên trình duyệt headless (Chromium): đăng nhập, mở CSDL, tìm/lọc/sắp xếp,
  mở ván, di chuyển bằng phím, chọn biến, bật engine thấy điểm thật từ
  Stockfish (không phải hằng số), bấm cây khai cuộc đi nước, tải PGN.
- Kiểm tra deploy: `https://chessdb.dsc.edu.vn/api/health` = `ok`, trang chủ
  phản ánh bản mới, không lỗi console/CSP.
- Cập nhật tài liệu: `docs/server.md` (API mới, CSP), ghi chú trong
  `server/AGENTS.md` nếu thêm quy tắc, và bảng trạng thái tính năng.
