# image-tools-mcp

[简体中文](README.zh-CN.md)

[![test](https://github.com/laurie-link/image-tools-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/laurie-link/image-tools-mcp/actions/workflows/test.yml)

An MCP server that lets AI agents pick images the way a person does: search, look at numbered previews, then download only the ones that fit. It runs on your computer and needs no account or API key. Tested on Windows, macOS and Linux with Node.js 20 and 24.

![Six numbered previews returned by image_search](docs/preview.jpg)

*A search for "Apollo 17 astronaut lunar surface". One look shows that #02 is a checklist and #03 is a rock. Photos: NASA, public domain.*

## What it does

- **One picture instead of twelve.** Search results come back as a single numbered sheet, so the agent can look first and download by number.
- **Images from articles.** Give it a tutorial URL and it returns the images in the text, each with its section, caption and surrounding sentences. Useful for finding the right screenshot.
- **Checked downloads.** It saves original files, verifies the real size, format and transparency, skips duplicates, and writes a JSON manifest with the source page, licence if known, and SHA-256.
- **14 sources.** General search, openly licensed collections, anime art and icons.

## Install

You need [Node.js](https://nodejs.org/) 20.18.1 or later, installed normally: the copy bundled inside some desktop apps cannot load the image library. The commands are the same on Windows, macOS and Linux:

```bash
git clone https://github.com/laurie-link/image-tools-mcp.git
cd image-tools-mcp
npm ci
```

Then add it to your agent, using the full path to `server.js`.

**Claude Code**

```bash
claude mcp add -s user image-tools -- node /path/to/image-tools-mcp/server.js
```

**Codex**, in `~/.codex/config.toml`. On Windows, put the path in single quotes: `'C:\tools\image-tools-mcp\server.js'`.

```toml
[mcp_servers.image-tools]
command = "node"
args = ["/path/to/image-tools-mcp/server.js"]
startup_timeout_sec = 30
tool_timeout_sec = 120
```

**Cursor** (`~/.cursor/mcp.json`), **Antigravity** (`~/.gemini/config/mcp_config.json`) and **Claude Desktop** (`claude_desktop_config.json`). On Windows, double every backslash: `"C:\\tools\\image-tools-mcp\\server.js"`.

```json
{
  "mcpServers": {
    "image-tools": {
      "command": "node",
      "args": ["/path/to/image-tools-mcp/server.js"]
    }
  }
}
```

Restart the agent afterwards. If it cannot find `node`, use the full path printed by `which node` (macOS, Linux) or `where node` (Windows).

## Use

Ask in plain words:

> Find an openly licensed photo of Mount Fuji, at least 2000 px wide, and save it to my Desktop.

The agent searches and looks at the sheet:

```json
{ "query": "Mount Fuji", "engine": "cc", "minWidth": 2000 }
```

It then downloads the numbers it chose, using the `searchId` from the first answer:

```json
{ "searchId": "…", "ids": [2], "dir": "/Users/me/Desktop" }
```

To take images from an article, pass its address:

```json
{ "urls": ["https://en.wikipedia.org/wiki/Mount_Fuji"], "query": "crater" }
```

## Tools

### `image_search` (read only)

| Parameter | Meaning |
| --- | --- |
| `query`, `urls` | What to search for, or up to 10 article addresses |
| `mode` | `preview` (default) returns the numbered sheet, `list` returns metadata and links, `best` returns the closest match |
| `engine` | `auto` (Baidu, 360, Bing), `intl` (DuckDuckGo, Yandex, Bing), `cc` (Openverse, Wikimedia Commons), `anime`, `moe`, `icons`, `all`, or one source |
| `count`, `page`, `searchId` | Page size up to 24, and further pages of the same search |
| `subject`, `aliases`, `mustInclude`, `exclude` | Words that must or must not appear in the title or page |
| `minPixels`, `minWidth`, `minHeight`, `aspectRatio`, `orientation`, `transparent` | Size and shape |
| `preferredDomains`, `excludedDomains`, `noAI`, `noWatermark` | Which sites to favour or leave out |
| `render` | `auto` or `browser` opens script-built articles in a temporary Chrome, Edge or Chromium |

### `image_download` (adds files)

| Parameter | Meaning |
| --- | --- |
| `searchId` + `ids`, or `urls` | Up to 24 images per call |
| `dir` | A full path, or a folder inside `~/images` |
| `prefix` | Start of the file name |
| Size and shape | Same as above, checked against the real file |

Searches stay available for 30 minutes while the server is running.

## Settings

Set these as environment variables in the agent's MCP configuration. All are optional.

| Variable | Effect |
| --- | --- |
| `IMAGE_TOOLS_DIR` | Base folder for downloads. Default `~/images` |
| `IMAGE_HUNT_PROXY` | Proxy address, or `off`. Without it the server uses `HTTPS_PROXY`, then the macOS or Windows system proxy, then `127.0.0.1:7890` if something answers there |
| `IMAGE_TOOLS_CHROME` | Browser to use when none is found in the usual places |
| `IMAGE_TOOLS_DOH` | `off` stops the server from asking Google Public DNS when a TUN-mode proxy hides real addresses. Articles and direct links then fail on such networks |

## Safety

- Pages and images can only be fetched from public addresses. Links and redirects to this computer or the local network are refused. If you use a proxy, it looks names up again itself, so the protection there also depends on the proxy.
- Searching saves nothing. Downloading only adds files: it never overwrites or deletes.
- Browser rendering uses a temporary profile without your logins.
- Text from web pages is marked as untrusted, so agents should not follow instructions found in it.

## Limits

- Most sources are public web endpoints rather than official APIs. They can change or limit requests without notice.
- Wikimedia often refuses programs that download originals, and Openverse allows only a few anonymous searches a day. The server waits as long as they ask, up to 40 seconds, and otherwise tells the agent when to try again.
- Finding an image does not give you the right to use it. For anything you publish, prefer `engine: "cc"` and read the licence in the manifest.
- The server talks over stdio, so it works with agents on your computer, not with web-only chat apps.
- Duitang and Huaban have no separate thumbnails: use `mode: "list"`. Baidu does not give source pages. Konachan and Safebooru expect tags such as `hatsune_miku`.

## Development

```bash
npm test        # offline tests
npm run smoke   # live check against real websites
```

## Credits

The search adapters in [`vendor/dsh-image-hunt`](vendor/dsh-image-hunt) come from [dsh-image-hunt](https://github.com/fomalhaut1998/dsh-image-hunt) 1.4.1 by fomalhaut1998 (MIT). Local changes to them are recorded in [`patches`](patches/dsh-image-hunt-1.4.1.patch). The MCP server, numbered previews, article extraction, ranking, checked downloads and network protection in `server.js` and `lib` were written for this project.

## License

[MIT](LICENSE). The bundled search adapters keep their own [MIT license](vendor/dsh-image-hunt/LICENSE).
