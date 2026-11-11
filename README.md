# 基于 Gitea 的工作管理工具

Windows 桌面应用，使用 Electron、Vue 3、Element Plus、Pinia 和 **TypeScript 5.9.3**，通过 Gitea API 管理项目、里程碑和工作内容。

## 快速使用

安装 `release/Gitea-Task-Flow-1.0.0-x64-Setup.exe`，或直接运行 `release/win-unpacked/Gitea工作管理工具.exe`。

1. 打开应用，点击“连接 Gitea 仓库”。
2. 填写服务地址、账号和密码；默认地址为 `http://10.52.41.10:3000`。
3. 点击“测试连接”，成功后“保存并连接”。
4. 默认选择 `admin/CFSU_DOC`（账号可访问时），也可切换到其他有工作内容功能的仓库。
5. 左侧按“项目 → 里程碑 → 工作内容”浏览，点击叶节点在右侧查看和编辑。

默认只展示未关闭的工作内容，可筛选全部、已关闭、负责人或指派给自己；搜索匹配编号、标题和正文。刷新时重新读取仓库快照，不进行后台轮询。

## 开发与构建

使用 Windows x64、Node.js 22.23.2 或兼容的新版本、npm。首次安装需要下载 npm 依赖及 Electron 运行时。

```powershell
npm ci --offline=false
npm run dev
```

只调试 Web 页面时运行：

```powershell
npm run dev-web
```

浏览器打开 **http://127.0.0.1:5173**。该模式支持 Vue 热更新，并通过同源的本地 API 转发层复用桌面端的 Gitea 业务逻辑；无需浏览器跨域配置。支持真实数据的读写操作，按界面正常登录和选择仓库即可。

Web 调试服务仅监听回环地址。账号密码、仓库选择只保存在开发进程内存，停止服务后清除；不会读取或修改桌面版加密配置，也不会写入浏览器本地存储。浏览器刷新可恢复当前开发会话；多个标签页共享同一个开发会话。请使用上述 `127.0.0.1` 地址，接口会验证同源来源。

如果网络通过 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量配置代理，安装前可执行 `$env:NODE_USE_ENV_PROXY='1'`，让 Electron 下载器使用该代理。若宿主设置过 `ELECTRON_RUN_AS_NODE`，启动开发应用前移除该环境变量。

```powershell
npm run typecheck  # 严格 TypeScript / Vue 类型检查
npm test          # API、分页、树、会话及状态测试
npm run build     # 生成 out/
npm run smoke     # 使用本机模拟 Gitea 启动真实 Electron，验证完整交互
npm run pack      # 类型检查、构建、Windows x64 NSIS 安装包
```

安装包输出到 `release/`，同时生成可直接运行的 `release/win-unpacked/`。当前未配置代码签名、自动更新或自动发布。所有依赖版本由 `package-lock.json` 固定。

## 功能与分组规则

- 工作内容支持新建、编辑标题与 Markdown 正文、多个负责人、调整或清空项目/里程碑、截止日期、关闭/重新打开。
- 评论支持查看及发表；标签只读。正文和评论经过 DOMPurify 清理，链接交由系统浏览器打开。
- 项目支持名称和描述的创建、编辑及关闭/重新打开。
- 里程碑支持名称、描述和截止日期的创建、编辑及关闭/重新打开。
- 从树的项目或里程碑节点创建工作内容时，预填当前分组。
- “项目与里程碑”管理界面可访问空分组和已关闭记录。关闭项目或里程碑不会批量关闭工作内容。
- 里程碑属于仓库。同一个里程碑可能在多个项目下展示，编辑它会影响所有引用它的分组。
- 缺失归属放入“未分配项目 / 未分配里程碑”，接口未返回对应项目时保留“未知项目 #ID”。空分组不出现在工作树中。
- 项目按中文名称排序，未分配项目置后；里程碑按截止日期倒序，无日期置后；工作内容按更新时间倒序。
- 不提供删除、拖拽调整、离线编辑、附件上传或评论编辑/删除。

## 数据、认证与安全边界

- 所有 Gitea 请求在主进程发出；使用 Basic Authentication，仓库列表由 `/api/v1/user/repos` 返回。
- UI 通过明确的 preload 业务方法与主进程通信。主进程校验调用窗口、仓库上下文及操作参数；没有任意 HTTP 或系统调用接口。
- `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`，禁止页面导航与弹出窗口。
- “记住密码”使用 Electron `safeStorage` 异步 API 和 Windows 系统加密；不可加密时仅在会话中保留密码。退出登录清除内存及磁盘凭据。
- 配置保存在 `app.getPath('userData')/connection.json`，不在项目目录。配置包含服务地址、用户名、仓库选择和可选的加密凭据。
- 源码、示例、日志、安装包不包含实际密码。首次运行需要自行填写。应用不访问 Gitea 数据库。
- 使用当前实例的 HTTP 地址时，请求传输由该服务地址的协议决定；配置支持 HTTPS。
- 请求设置 20 秒超时。写请求不自动重试，结果未知时提示先刷新核对，防止重复创建或发表评论。
- 所有写操作最终服从 Gitea 权限校验；归档仓库在客户端禁用编辑。

## 并发、冲突与错误恢复

- 切换账号或仓库取消旧请求，主进程及界面都用上下文序号忽略迟到响应；提交过程中禁止切换和重复提交。
- 刷新成功后整体替换快照；任何分页失败都不显示部分数据。刷新失败保留上次完整快照并标记过期。
- 编辑前重新读取服务端记录，对比实际可编辑字段。正文带上 `content_version`，409 时保留草稿。
- 冲突界面可加载最新版本，并将原草稿保留在折叠区域供手动合并；不自动覆盖服务端变更。
- 除正文版本检查外，其他字段是保存前比较，不具备原子并发保证。
- 关闭编辑弹窗、切换有评论草稿的工作内容、退出应用时提供未保存提醒。提交成功以返回的服务端记录更新 UI，并刷新仓库快照。

## API 兼容性

目标为 `http://10.52.41.10:3000` 的 Gitea `1.26.1.1`，按该实例 `/swagger.v1.json` 适配，不假定其他版本具备同样的项目接口。

| 能力 | 接口 |
| --- | --- |
| 验证账号 / 仓库列表 | `GET /user`、`GET /user/repos` |
| 仓库快照 | `GET /repos/{owner}/{repo}` 及其 `/projects`、`/milestones`、`/issues`、`/assignees` |
| 工作内容 | `POST /issues`、`GET/PATCH /issues/{number}` |
| 评论 | `GET/POST /issues/{number}/comments` |
| 项目 | `POST /projects`、`GET/PATCH /projects/{id}`、`POST /projects/{id}/open\|close` |
| 里程碑 | `POST /milestones`、`GET/PATCH /milestones/{id}` |

上表路径均在 `/api/v1` 下；仓库业务路径均带仓库前缀。列表分页读取，项目和里程碑使用 `state=all`，工作内容使用 `state=all&type=issues`。评论按当前 Swagger 的非分页列表接口读取。

目标实例缺少 `CreateProjectOption` 和 `EditProjectOption` 的完整 Swagger 定义，因此项目请求体由适配层手写：创建发送 `title`、`description`、`template_type: none`、`card_type: images_and_text`，编辑只发送标题和描述。清除里程碑截止日期使用 Gitea 零时间表示。上述写入行为已使用模拟 API 验证；真实实例写入兼容性尚未通过真实写操作验证。

## 验证方式

单元测试在 `tests/`。`scripts/smoke.mjs` 启动隔离的本机模拟服务与真实 Electron，验证登录、三级树、编辑、评论、草稿提醒、冲突恢复、项目创建、工作创建/关闭/重开、系统加密、重启恢复和退出登录。所有测试写入仅发生在模拟服务的内存中。

只读联调使用环境变量，避免将凭据写入脚本：

```powershell
# 在本机设置 GITEA_USERNAME、GITEA_PASSWORD；可选 GITEA_BASE_URL
node scripts/smoke.mjs --live
```

`--live` 会在 Electron 主进程阻止所有非 GET 网络请求，仅验证登录、仓库、树、详情及只读数量。测试配置和截图输出到已忽略的 `test-results/`；真实服务截图可能包含业务标题，不打入安装包。

模块布局：`src/main` 为 API、会话和配置；`src/preload` 为受限桥接；`src/shared` 为类型和分组；`src/renderer` 为 Vue 界面。
