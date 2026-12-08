# DAAM Tauri 薄壳

## M1-S1 桌面交接

2026-12-07，Windows 11。以下实现对应 [M1 桌面 IPC 契约](../../../docs/contracts/runtime_ipc.json)。下方 M0 记录保留原方案及其验证结果。

- [窗口命令](src/windows.rs) 和 [Tauri 权限](capabilities/) 按调用窗口授权。只有 `pet_window` 获得 `core:window:allow-start-dragging`。桌宠和气泡能调用 `sync_bubble_anchor` 与 `open_workbench_window`，工作台能调用 `recall_pet_window`。应用命令同时检查调用方窗口标签。
- 前端通过 `invoke("sync_bubble_anchor", { visible, width, height })` 显示或隐藏气泡。宽和高可省略并沿用当前窗口尺寸。显式尺寸用逻辑像素，宽为 120 至 600，高为 80 至 480。气泡优先置于桌宠右侧，右侧放不下且左侧有空间时放到左侧，再限制在当前显示器工作区内。工作区扣除了任务栏。切换显示器时以目标显示器比例计算位置，再用窗口当前 DPI 转换为 Tauri 的逻辑位置。气泡由不可激活的工具窗口显示，鼠标可点击动作按钮。 [Tauri 窗口 API](https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindow.html) · [Tauri 显示器工作区](https://docs.rs/tauri/latest/tauri/window/struct.Monitor.html)
- `open_workbench_window` 恢复、显示并聚焦工作台。工作台的 `recall_pet_window` 和托盘的「召回桌宠」共用实现，将桌宠放到主显示器工作区中心，并重新定位可见气泡。托盘的气泡开关也使用同一套定位逻辑。 [Tauri 事件与托盘接入](src/main.rs)
- [CSP](tauri.conf.json) 增加 `img-src 'self' data: blob:`，允许前端显示后端认证后下载的 Blob 图片，同时用 `object-src 'none'`、`base-uri 'self'` 和 `form-action 'none'` 限制页面可发起的操作。
- [关停状态解析](src/shutdown.rs) 接受有无原因短语的 HTTP 200 和 202。后端日志在启动时达到 25 MiB 就尝试滚动到 `backend.log.bak`。新句柄允许删除共享。外部读取器阻止改名时，记录失败原因后继续尝试追加原日志，让滚动失败本身不会中止启动。 [Windows 文件共享标志](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew)
- `cargo test --locked --offline` 通过 11 项默认单测，其中包括工作区靠边、负坐标、超大尺寸和无原因短语的 HTTP 状态。用隔离数据、内存 keyring 和 replay 模式运行 `--include-ignored` 时共 12 项通过，额外覆盖真实 Windows Job Object 的十轮退出和强制回收。离线 `cargo check`、`cargo build --locked --offline --features custom-protocol`、现有前端的 TypeScript 与 ESLint 检查也通过。待前端接入后在真实桌面验证混合 DPI 显示器和输入焦点行为。

## M0 Tauri 薄壳

2026-12-07，Windows 11，Rust 1.100.1。薄壳接入了冻结的 [Python 运行期契约](../../../docs/contracts/runtime_ipc.json)。后端仍负责 HTTP、WebSocket、SQLite 和退出前刷盘，Rust 负责窗口、IPC 与进程生命周期。

## 依赖决定

本轮用户明确批准 `tauri-build`、`serde`、`serde_json` 和 `windows-sys`。锁定的直接版本分别是 2.8.0、1.0.229、1.0.157 和 0.61.2。规划已有的 `tauri` 和 `tauri-plugin-single-instance` 分别锁到 2.13.0 和 2.5.5。官方模板的构建和 JSON 库用于校验 bootstrap 与握手，并生成 IPC 响应。稳定 Rust 的进程接口还无法设置所需的 Windows 进程创建属性，所以用 `windows-sys` 调用微软公开的 Win32 API。复现使用 [Cargo.lock](Cargo.lock)。[Tauri 配置文档](https://v2.tauri.app/develop/configuration-files/) · [Rust Windows 进程扩展](https://doc.rust-lang.org/nightly/std/os/windows/process/trait.CommandExt.html#tymethod.spawn_with_attributes) · [Microsoft 进程创建属性](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute)

## 实现与选择

- [bootstrap.rs](src/bootstrap.rs) 按契约依次查找显式 `DAAM_BOOTSTRAP_PATH`、数据目录内的 `bootstrap.json`、开发构建下的仓库根 `bootstrap.json`。读取已有配置，环境变量仍优先于 bootstrap 中的状态目录和开发模式。缺少配置、路径无效或版本不符会在启动 Python 前报错。
- [win_process.rs](src/win_process.rs) 通过 Windows 系统随机源生成 32 字节令牌。Python 由绝对路径启动，使用 `CREATE_NO_WINDOW`，令牌只通过子进程环境传入。启动时通过 `PROC_THREAD_ATTRIBUTE_JOB_LIST` 加入 `KILL_ON_JOB_CLOSE` Job Object。Windows 的虚拟环境入口会再派生进程，创建时加入 Job 可以消除先启动、后归组的竞态。句柄继承名单只含三个标准输入输出句柄。后端 stderr 追加到数据目录内的 `logs/backend.log`，启动时将达到 25 MiB 的日志转为一份备份。 [Microsoft 进程与句柄继承](https://learn.microsoft.com/en-us/windows/win32/procthread/creating-processes)
- [runtime.rs](src/runtime.rs) 等待至多 10 秒并校验约定的单行 ready JSON，同时确认握手 PID 属于 Job。退出时用已有 [shutdown.rs](src/shutdown.rs) 发送冻结的 `POST /internal/shutdown`，与等待进程树退出共享 2 秒截止时间。异常或超时由 Job 句柄关闭兜底。
- [main.rs](src/main.rs) 注册单实例插件，开发模式显式设置 `DAAM_ALLOW_MULTI_INSTANCE=1` 才可绕过。三窗共享数据目录下的 `WebView2` 配置目录。仅三个冻结窗口可以调用 `get_runtime_config`，权限由 [capability](capabilities/daam-windows.json) 与窗口标签共同校验。托盘可打开工作台或退出，关闭工作台窗口会将其隐藏。开发页面来自 `127.0.0.1`，默认端口 5173，`DAAM_VITE_PORT` 可覆盖。生产静态资源来自 `../dist`，当前不生成安装包。 [Tauri 单实例插件](https://v2.tauri.app/plugin/single-instance/) · [Tauri Windows WebView](https://docs.rs/tauri/latest/x86_64-pc-windows-msvc/tauri/webview/struct.WebviewWindowBuilder.html)

## 验证记录

- 默认配置的 `cargo check --locked --offline --all-targets`、`cargo build --locked --offline` 与三个 Rust 单测通过。最终测试用临时状态和 `DAAM_KEYRING_BACKEND=memory`、`DAAM_LLM_MODE=replay` 同时运行 Windows 集成测试。十次启动都记录了三个 Job 成员，正常退出耗时 276–297 毫秒，全部成员均结束。额外一轮关闭 Job 句柄同样回收了三个成员。
- 用本机临时网页和动态 Vite 端口完成 WebView2 开发验证。三个窗口分别调用 `get_runtime_config`、带令牌访问 HTTP，并通过 WebSocket 首帧鉴权。测试第二个壳进程退出，首次实例被强制关闭后，后端端口也关闭。
- 使用 `custom-protocol` 和临时嵌入资源验证生产模式。首次测试将绝对 Windows 资源路径解析为文件 URL，被导航规则拒绝。将测试路径改为正式配置采用的相对目录后，三个窗口从 `http://tauri.localhost` 加载并通过 IPC、HTTP 和 WebSocket 鉴权。设置 `DAAM_ALLOW_MULTI_INSTANCE=1` 仍保持生产单实例。关闭最后一窗触发优雅关停，288 毫秒后应用退出并确认后端发现文件已清理。测试结束后恢复默认构建配置，调试端口与测试权限仅用于临时会话。 [WebView2 调试环境变量](https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/debug-visual-studio-code)

## 接入前端

仓库内的实际桌面前端待串行交接。开发时需要满足冻结格式的本机 bootstrap，并设置 `DAAM_DEV_MODE=1` 或在 bootstrap 中设置 `dev_mode: true`。启动 Vite 后从仓库根运行：

```powershell
$env:CARGO_HOME = 'L:\DAAM\.tmp_run\cargo-home'
$env:CARGO_INCREMENTAL = '0'
$env:RUSTC_WRAPPER = 'sccache'
cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline
```

`CARGO_HOME` 指向本次已预热的同盘缓存。开发版验证通过后，生产前端产物应落在 `apps/desktop/dist`。M0 的前端界面、托盘其余自救动作和封板验收仍需后续交接。
