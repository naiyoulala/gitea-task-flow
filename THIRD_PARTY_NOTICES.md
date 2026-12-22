# 第三方软件声明

Gitea 工作管理的原创代码采用 [MIT 许可证](LICENSE)。第三方软件及资源保留各自的版权和许可条件。

## 随发布版本提供的文件

- 桌面版的 resources 目录包含 `main-licenses.md` 和 `renderer-licenses.md`，分别列出主进程和界面构建时合并的依赖及许可文本。Electron 和 Chromium 的许可文件由 Electron 发行版提供。
- Web 版的服务端目录包含 `server-licenses.md`，静态目录包含 `renderer-licenses.md`。分发 Web 版时请一并保留这些文件、本声明及项目许可证。
- PDF.js 的字符映射、字体、色彩配置及解码器许可文件位于界面资源的 `pdf-assets/` 子目录。图标来源和历史授权见 `icon-LICENSE.txt`。

## 组件说明

- 专注倒计时的主题和提示音来自 NaiyouRest（基于 Pomotroid），原作者为 Christopher Murphy。MIT 许可全文随应用资源保存在 `focus/LICENSE.txt`。

- 图表布局组件 [elkjs 0.12.2](https://www.npmjs.com/package/elkjs/v/0.12.2) 按 [Eclipse Public License 2.0](https://opensource.org/license/epl-2-0) 分发。该组件的源码按同一协议提供，可[查看对应发布提交](https://github.com/kieler/elkjs/tree/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d)或[下载源码压缩包](https://github.com/kieler/elkjs/archive/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d.zip)。底层布局算法由 [Eclipse Layout Kernel](https://github.com/eclipse-elk/elk) 提供。
- DOMPurify 选用 Apache-2.0，JSZip 选用 MIT。
- Element Plus 2.14.8 采用 MIT。本项目通过 `scripts/patch-element-plus.mjs` 在安装时增加文本框卸载后的空值检查。

依赖版本由 `package-lock.json` 锁定。更新依赖时请同时核对上述源码链接、授权选择和构建生成的许可清单。
