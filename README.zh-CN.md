# image-tools-mcp

[English](README.md)

[![test](https://github.com/laurie-link/image-tools-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/laurie-link/image-tools-mcp/actions/workflows/test.yml)

让 AI 像人一样挑图的 MCP 服务：先搜，看一眼带编号的预览，再只下载选中的那几张。它在你自己的电脑上运行，不需要账号和密钥。已在 Windows、macOS、Linux 上用 Node.js 20 和 24 测试通过。

![image_search 返回的六张编号预览](docs/preview.jpg)

*搜索 “Apollo 17 astronaut lunar surface” 的结果。看一眼就知道 #02 是清单、#03 是石头。图片来自 NASA，属于公有领域。*

## 能做什么

- **十二张图合成一张看。** 搜索结果拼成一张带编号的图，AI 先看画面，再按编号下载。
- **从文章里取图。** 给一个教程网址，它返回正文里的图片，连同所在章节、图注和前后文，适合找某一步的截图。
- **下载前先检查。** 保存的是原图，会核对真实尺寸、格式和透明度，跳过重复文件，并写一份清单，记下来源网页、已知的许可和文件校验值。
- **14 个图源。** 综合搜图、可自由使用的图库、二次元和图标。

## 安装

需要正常安装的 [Node.js](https://nodejs.org/) 20.18.1 或更高版本，有些桌面软件自带的 Node 加载不了图片处理库。Windows、macOS、Linux 的命令相同：

```bash
git clone https://github.com/laurie-link/image-tools-mcp.git
cd image-tools-mcp
npm ci
```

然后登记到你用的 AI 工具里，路径换成 `server.js` 的完整位置。

**Claude Code**

```bash
claude mcp add -s user image-tools -- node /实际位置/image-tools-mcp/server.js
```

**Codex**：写进 `~/.codex/config.toml`。Windows 的路径用单引号，例如 `'C:\tools\image-tools-mcp\server.js'`。

```toml
[mcp_servers.image-tools]
command = "node"
args = ["/实际位置/image-tools-mcp/server.js"]
startup_timeout_sec = 30
tool_timeout_sec = 120
```

**Cursor**（`~/.cursor/mcp.json`）、**反重力 Antigravity**（`~/.gemini/config/mcp_config.json`）、**Claude 桌面版**（`claude_desktop_config.json`）：Windows 路径里的每个反斜杠要写两个，例如 `"C:\\tools\\image-tools-mcp\\server.js"`。

```json
{
  "mcpServers": {
    "image-tools": {
      "command": "node",
      "args": ["/实际位置/image-tools-mcp/server.js"]
    }
  }
}
```

改完重启 AI 工具。如果提示找不到 `node`，把它换成完整路径：macOS、Linux 用 `which node` 查，Windows 用 `where node` 查。

## 使用

直接说需求就行：

> 找一张可以自由使用的富士山照片，宽度至少 2000 像素，存到桌面。

AI 会先搜索并看预览：

```json
{ "query": "Mount Fuji", "engine": "cc", "minWidth": 2000 }
```

再用第一步返回的 `searchId`，按编号下载选中的图：

```json
{ "searchId": "…", "ids": [2], "dir": "/Users/me/Desktop" }
```

要从文章里取图，就传网址：

```json
{ "urls": ["https://en.wikipedia.org/wiki/Mount_Fuji"], "query": "crater" }
```

## 工具

### `image_search`（只读）

| 参数 | 说明 |
| --- | --- |
| `query`、`urls` | 搜索词，或最多 10 个文章网址 |
| `mode` | `preview`（默认）返回编号拼图，`list` 返回信息和链接，`best` 返回最接近的一张 |
| `engine` | `auto`（百度、360、必应）、`intl`（DuckDuckGo、Yandex、必应）、`cc`（Openverse、维基共享资源）、`anime`、`moe`、`icons`、`all`，或单个图源 |
| `count`、`page`、`searchId` | 每页最多 24 张，以及同一次搜索的后续页 |
| `subject`、`aliases`、`mustInclude`、`exclude` | 标题或网页里必须有、不能有的词 |
| `minPixels`、`minWidth`、`minHeight`、`aspectRatio`、`orientation`、`transparent` | 尺寸和形状 |
| `preferredDomains`、`excludedDomains`、`noAI`、`noWatermark` | 优先或排除哪些网站 |
| `render` | `auto` 或 `browser` 会用临时的 Chrome、Edge 或 Chromium 打开靠脚本生成的文章 |

### `image_download`（会新增文件）

| 参数 | 说明 |
| --- | --- |
| `searchId` 加 `ids`，或 `urls` | 每次最多 24 张 |
| `dir` | 完整路径，或 `~/images` 里的文件夹 |
| `prefix` | 文件名开头 |
| 尺寸和形状 | 与上表相同，按真实文件核对 |

服务运行期间，每次搜索的结果保留 30 分钟。

## 设置

在 AI 工具的 MCP 配置里以环境变量的形式填写，都可以不填。

| 变量 | 作用 |
| --- | --- |
| `IMAGE_TOOLS_DIR` | 下载的根目录，默认 `~/images` |
| `IMAGE_HUNT_PROXY` | 代理地址，或 `off` 关闭。不填时依次使用 `HTTPS_PROXY`、macOS 或 Windows 的系统代理，最后试 `127.0.0.1:7890` |
| `IMAGE_TOOLS_CHROME` | 常见位置找不到浏览器时，指定浏览器路径 |
| `IMAGE_TOOLS_DOH` | 代理软件的 TUN 模式会隐藏真实地址，这时服务会向 Google 公共 DNS 核对。设为 `off` 可关闭，但这种网络下文章取图和直链下载会失败 |

## 安全

- 网页和图片只能从公网地址获取，指向本机或局域网的链接和跳转都会被拒绝。走代理时域名由代理再解析一次，所以这时的防护也取决于代理。
- 搜索不保存任何文件。下载只新增文件，不覆盖、不删除。
- 浏览器渲染使用临时配置，不带你的登录状态。
- 网页文字会标为不受信任的内容，AI 不应执行其中的指令。

## 局限

- 多数图源是公开网页接口，不是官方 API，可能随时变化或限制访问。
- 维基共享资源经常拒绝程序下载原图；Openverse 每天只允许少量匿名搜索。服务会按对方要求的时间等待，最多 40 秒，超过就告诉 AI 什么时候再试。
- 找到图片不等于有权使用。要公开发布的内容，优先用 `engine: "cc"`，并查看清单里的许可。
- 通过标准输入输出通信，只适用于本机运行的 AI 工具，不适用于纯网页聊天。
- 堆糖和花瓣没有单独的缩略图，请用 `mode: "list"`。百度不提供来源网页。Konachan 和 Safebooru 要用 `hatsune_miku` 这样的标签。

## 开发

```bash
npm test        # 离线测试
npm run smoke   # 用真实网站做联网检查
```

## 致谢

[`vendor/dsh-image-hunt`](vendor/dsh-image-hunt) 里的图源适配来自 fomalhaut1998 的 [dsh-image-hunt](https://github.com/fomalhaut1998/dsh-image-hunt) 1.4.1（MIT 许可），本地改动记录在 [`patches`](patches/dsh-image-hunt-1.4.1.patch)。`server.js` 和 `lib` 里的 MCP 服务、编号预览、文章取图、排序、下载检查和网络防护是本项目编写的。

## 许可

[MIT](LICENSE)。内置的图源适配保留原作者的 [MIT 许可](vendor/dsh-image-hunt/LICENSE)。
