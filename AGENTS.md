# Repository Guidelines

## 项目结构与职责

本项目为“Gitea 工作管理”，采用 Electron、Vue 3、Element Plus、Pinia 和 TypeScript 5.9.3。

- `src/main/`：Gitea API、连接配置、会话及桌面能力。
- `src/preload/`：具有明确类型的受限 IPC 桥接。
- `src/shared/`：公共类型、树分组、日期及附件规则。
- `src/renderer/src/`：Vue 页面、组件、状态和主题；组件位于 `components/`。
- `src/web/`：浏览器调试模式的本地服务。
- `tests/`：单元测试与脱敏夹具；`scripts/`：冒烟测试、图标生成等工具。
- `src/renderer/public/`、`build/`：图标资源；`.github/workflows/`：CI 工作流。
- `out/`、`release/`、`test-results/`：生成内容，不提交到版本库。

## 开发与验证命令

使用 Node.js 22 和 npm，安装依赖执行 `npm ci`，依赖变更同步提交 `package-lock.json`。

- `npm run dev`：启动 Electron 开发模式。
- `npm run dev-web`：启动浏览器调试，地址为 `http://127.0.0.1:51173/`。
- `npm run typecheck`：执行 Vue/TypeScript 类型检查。
- `npm test`：运行 Vitest 单元测试。
- `npm run build`：编译应用代码，不生成安装包。
- `npm run smoke`、`npm run smoke:web`：桌面及浏览器冒烟测试；桌面测试需先编译。

## 编码约定

沿用现有两空格缩进、单引号及省略行尾分号的 TypeScript 风格。Vue 使用 `<script setup lang="ts">`，组件采用 PascalCase，如 `WorkTree.vue`；函数、变量采用 camelCase，组合函数以 `use` 开头。当前未配置独立 ESLint 或 Prettier，不进行无关格式化。中文界面统一将工单称为“工作内容”。

## 测试与执行要求

**修改代码后主动执行相关测试和类型检查，但不要主动打包。** 涉及交互时补充相应冒烟验证，测试失败应排查并如实说明；纯文档修改检查内容与 Markdown 即可。

Vitest 使用 Node 环境，测试文件命名为 `tests/*.test.ts`，共用夹具放在 `tests/fixtures.ts`。没有强制覆盖率百分比；重点验证分页、筛选、跨仓库隔离、冲突、失败恢复和持久化。自动化测试使用模拟服务与独立配置，不修改真实 Gitea 数据。

未经用户明确要求，不运行 `npm run pack`、`npm run build:win`、`npm run build:mac`，也不触发云端打包工作流。验证完成后报告改动、测试结果及限制。

## 提交与合并请求

沿用历史中的 `类型(范围): 中文说明` 格式，例如 `feat(附件): 支持普通文件上传`、`build(macOS打包): 添加双架构构建`。每次提交聚焦一个主题。合并请求说明问题、修改后的行为、验证命令及已知限制；关联相关工作内容，界面修改附亮色或暗色截图。避免提交凭据、日志或业务截图。

## 安全与架构边界

业务访问仅通过 Gitea API，不直连数据库。保留上下文隔离和沙箱，不向渲染进程暴露任意 HTTP 或系统调用。凭据不得写入源码、测试夹具或日志；密码持久化使用 Electron 系统加密。新增接口同步维护公共类型、preload 和 Web 桥接，切换账号或仓库时保持旧请求取消与迟到响应隔离。
