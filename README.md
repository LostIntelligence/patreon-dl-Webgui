# patreon-dl-gui

A Node.js web interface for [patreon-dl](https://github.com/patrickkfkan/patreon-dl). The service hosts the download UI and a content browser on separate ports.

## Features

- Download posts by a creator, in a collection or single post. Includes patron-only content provided you have a subscription to access it.
- Download products purchased from a creator's shop.
- Items included in downloads:
  - videos
  - images
  - audio
  - attachments
  - embedded videos from YouTube, Vimeo and SproutVideo
- Configure downloader options, filters, output formats, request behavior, and logging through the settings JSON editor
- Import and export downloader settings as JSON
- View live download logs and abort active downloads
- Browse downloaded content through the automatically started content server

> [!NOTE]  
> Patreon-hosted videos protected by DRM are skipped by default. You can force-download them via "Include -> Protected media", but the downloaded files will remain unplayable due to encryption.

## Browsing downloaded content

The content server starts with the web app and serves the mounted downloads directory at `http://<server-ip>:8080` by default. Change the port with `CONTENT_PORT`. It serves downloads created by this app and compatible `patreon-dl` releases.

## Settings and Compatibility

The web settings panel edits the `patreon-dl` `DownloaderOptions` object as JSON. It can import/export JSON option files; legacy desktop `.conf` files are not imported directly. The output directory is fixed to the mounted downloads directory for container safety, and Patreon cookies are supplied per analysis rather than persisted in settings.

### Browseability of downloaded content

Through its bundled `patreon-dl-server` executable, `patreon-dl` v3.0.0 onwards can serve content downloaded by `patreon-dl-gui` v2.2.0 and higher.

The content server can browse compatible downloads made by `patreon-dl` v3.0.0 and higher.

As is the case with config files, to ensure there will be no compatibility issues, you should match the `patreon-dl-gui` version with the `patreon-dl` version used by it.

### Version matching

The following table lists the version of `patreon-dl` used by each version of `patreon-dl-gui`:

| `patreon-dl-gui` version | `patreon-dl` version used |
|--------------------------|---------------------------|
| v1.0.0 - v2.0.0          | v2.4.1                    |
| v2.1.0                   | v2.4.2                    |
| v2.2.0                   | v3.0.0                    |
| v2.3.0                   | v3.1.0                    |
| v2.4.0                   | v3.2.0                    |
| v2.4.1                   | v3.2.1                    |
| v2.4.2                   | v3.3.1                    |
| v2.5.0                   | v3.4.0                    |
| v2.6.0                   | v3.5.0                    |
| v2.7.0                   | v3.6.0                    |
| v2.7.1 - v2.7.2          | v3.6.1                    |
| v2.8.0                   | v3.7.1                    |
| v2.9.0                   | v3.8.1                    |
| v2.10.0                  | v3.9.0                    |

## Running from source

You need Node.js v22.12.0 or higher. Install dependencies with `npm install`, set `WEB_PASSWORD` to a password of at least 12 characters, then run `WEB_PASSWORD='<your-password>' npm start`. The interface listens on port `3000` by default; the content browser listens on port `8080`. Set `PORT` or `CONTENT_PORT` to change those ports.

## Docker web mode

The app is a Node.js web service. It analyzes Patreon URLs with a session cookie supplied by the user and downloads to `./data/downloads`.

To run it without cloning the repository, download `docker-compose.yml` into a new directory:

```
$ curl -O https://raw.githubusercontent.com/LostIntelligence/patreon-dl-Webgui/master/docker-compose.yml
```

Before starting, open `docker-compose.yml` and replace the `WEB_PASSWORD` placeholder with your own password of at least 12 characters. No `.env` file is needed.

The password is stored in plaintext in the Compose file and is visible to users who can inspect the container. Do not share or commit your edited file.

Then pull and start the image:

```
$ docker compose pull
$ docker compose up -d
```

Compose stores downloads and app data in a `data` directory beside the Compose file.

### Optional diagnostic logging

Diagnostic logging is disabled by default. To enable it for a test run, set `DEBUG_LOGGING` to `true` in the shell before starting Compose:

```powershell
$env:DEBUG_LOGGING = "true"
docker compose up -d
```

In Bash, use `DEBUG_LOGGING=true docker compose up -d`. The diagnostic trace is written only to `./data/logs/patreon-dl-debug.log`, not to Docker's console logs. Files rotate at 10 MB, keeping three backups. Disable it by setting `DEBUG_LOGGING` to `false` and running `docker compose up -d` again.

The trace records analysis stages, Patreon response status and content type, Cloudflare challenge metadata, target identification, and downloader log messages. Cookie values, raw request/response headers, response bodies, and URL query strings are excluded or redacted. The log can still contain Patreon URL paths and downloader error details; keep it private and review it before sharing.

Open `http://localhost:3000` (or `http://<server-ip>:3000`) and sign in with `WEB_PASSWORD`. To change the host port, edit the published port in the Compose file. A successful login creates a 12-hour HttpOnly, SameSite session cookie; the browser UI no longer handles an API bearer token. For patron-only pages, paste the `Cookie` request header from your own signed-in Patreon browser. The Patreon cookie is kept in server memory and sent to Patreon for analysis/downloads; it is not written to the data volume. The interface supports page analysis, downloads, live logs, settings, and aborting an active download.

### Extracting a Patreon cookie for the downloader

Use the session cookie from a browser where you are signed in to Patreon. The downloader needs the complete `Cookie` request header, not a browser cookie export file and not only the value of a single named cookie.

1. Sign in to Patreon in Chrome, Edge, Firefox, or another browser.
2. Open Developer Tools (`F12`) and select the **Network** tab.
3. Reload a Patreon page that you have access to, or open a Patreon post or creator page.
4. In the Network list, select a request sent directly to `patreon.com` or a `*.patreon.com` hostname.
5. Find the request headers and locate `Cookie`. In Chrome or Edge, this may be under **Request Headers**; enable **Raw** or **View source** if the headers are presented compactly. In Firefox, find `Cookie` under **Request Headers**.
6. Copy the entire header value, after the `Cookie:` label. It is a semicolon-separated string, for example:

   ```text
   session_id=...; __cf_bm=...; identity=...
   ```

7. Paste the value into **Patreon cookie header** in the web interface, before analyzing the Patreon URL.

Do not copy `Set-Cookie` response headers or paste text that includes the `Cookie:` label. Do not use `document.cookie` in the browser console: it does not expose the HttpOnly cookies used by Patreon and will produce an incomplete header.

The cookie is sent only while the Patreon page is analyzed and for that analysis's download. Patreon may expire or revoke it, in which case extract a new one and analyze the page again. Treat the header as a password, because it grants access to your Patreon session. Only use it on a trusted instance, and never share or publish it.

### Troubleshooting a 403 response

A `403 Forbidden` response is not always a Patreon membership error. It can also come from Cloudflare when it challenges the downloader's server-side request before Patreon serves the page. With `DEBUG_LOGGING=true`, inspect the diagnostic logfile for the status and Cloudflare challenge metadata; otherwise use a request inspector to look for a `Cf-Mitigated: challenge` header or challenge HTML.

When a page loads but its bootstrap data no longer identifies a target, the analyzer can fall back to recognized Patreon URL formats, including slug-and-ID post links. This fallback cannot help when Patreon returns a 403 before serving the page.

If a public post is publicly marked as accessible and it still returns `403`, try first with no cookie to confirm that the URL is reachable. If the post works in an ordinary browser but not through the app, the server's IP address may be blocked or challenged. A valid Patreon cookie only authenticates Patreon; it cannot always bypass a Cloudflare challenge or anti-bot check. Hosting the app with a different egress IP, or retrying from a residential network, may be required.

This differs from an authorization failure for patron-only content: membership or purchase access is still required for restricted posts. A session can be valid even if the account does not have access to a specific patron-only post.

When using HTTPS through a reverse proxy, set `COOKIE_SECURE` to `"true"` in the Compose file so session cookies are sent only over HTTPS. The content server on port `8080` is separate and does not have login protection; only expose it on a trusted network or put it behind an authenticated reverse proxy.

Password login is enabled by default. For a fully isolated host, you can explicitly disable it and bind both Docker ports to loopback by editing the Compose file:

Set `AUTH_MODE` to `none` and change the host addresses in `ports` from `0.0.0.0` to `127.0.0.1`, then run `docker compose up -d`.

In this mode, neither the API nor content browser has access control. Do not use it when the ports are reachable by other machines. `AUTH_MODE=none` is an explicit opt-out; password mode remains the default.

The content server starts automatically on port `8080` and serves files from `./data/downloads`. Open `http://<server-ip>:8080` to browse completed downloads. To change its host port, edit the published port in the Compose file. Unlike the app UI, the content server does not require the workspace password; only publish this port on a trusted network, or protect it with a firewall/authenticated reverse proxy. Use HTTPS for remote access.

The web settings panel supports the `patreon-dl` downloader options as JSON, saves them in the data volume, and can import/export JSON settings. The browser provides file selection for config import/export; output is constrained to the mounted downloads directory. Patreon cookies are entered per analysis and are held in memory only. Browser-based automatic cookie acquisition and YouTube account linking are not available in a server-hosted app.

## Electron vs Web

| Area | Electron releases (through v2.10.0) | Web v3.0.0 |
| --- | --- | --- |
| Launch | Installed desktop app | Node.js or Docker service at `IP:port` |
| Patreon page | Embedded browser with session/cookie capture | Enter a Patreon URL and paste a cookie for restricted content |
| Configuration | Native editor and `.conf` files | `patreon-dl` options JSON editor with browser import/export |
| Download output | User-selected local directory | Mounted data directory, fixed to `data/downloads` in Docker |
| Download browsing | Separate Server Console, started manually | Content server starts with the app on its own port |
| Access control | Local desktop user | Password and expiring HTTP-only session cookie by default; optional no-auth mode for isolated hosts |
| YouTube account link | Built-in account configuration | Not available; custom downloader options can still be configured |
| Packaging | Windows/Linux desktop installers | Docker image or Node.js service |

## Changelog

v3.0.0
- Replace the Electron desktop app with a Node.js web service and Docker deployment.
- Start the content browser automatically alongside the download interface.
- Add persistent downloader options with JSON import/export.
- Replace the browser-visible API token with password login, login throttling, and expiring HTTP-only session cookies.
- Allow explicitly disabling login for services isolated behind loopback binding or network controls.
- Remove embedded browser login, native file dialogs, YouTube account linking, and direct legacy `.conf` import.

v2.10.0
- Update `patreon-dl` library to v3.9.0 ([changelog](https://github.com/patrickkfkan/patreon-dl/blob/f35991806e4c14a449b8822e1286282c00c9a91a/CHANGELOG.md)).
- Add support for `media.index` in media filename format ([#60](https://github.com/patrickkfkan/patreon-dl-gui/issues/60)).
- Add support for custom embed downloaders.

v2.9.0
- Update `patreon-dl` library to v3.8.1 ([changelog](https://github.com/patrickkfkan/patreon-dl?tab=readme-ov-file#changelog)).
- Add function to save / reset default settings. Access via `File -> Default Settings` menu.

v2.8.0
- Update `patreon-dl` library to v3.7.1 ([changelog](https://github.com/patrickkfkan/patreon-dl?tab=readme-ov-file#changelog))
- Add more insertable fields to `Output -> Media filenmae format` input
- Add `Include -> Protected media` option
- Fix certain collection-type targets not identified

v2.7.2
- Fix target identification issues with "cw" pages ([#50](https://github.com/patrickkfkan/patreon-dl-gui/issues/50)).
- Vimeo download script: include search params in player URL.

v2.7.1
- Update `patreon-dl` library to v3.6.1 ([changelog](https://github.com/patrickkfkan/patreon-dl?tab=readme-ov-file#changelog))
- Fix Embedly download script error on retrying with alternative URL ([patreon-dl#118](https://github.com/patrickkfkan/patreon-dl/issues/118)).

v2.7.0
- Update `patreon-dl` library to v3.6.0 ([changelog](https://github.com/patrickkfkan/patreon-dl?tab=readme-ov-file#changelog))
- Add SproutVideo support (requires [yt-dlp](https://github.com/yt-dlp/yt-dlp))

v2.6.0
- Update `patreon-dl` library to v3.5.0:
  - Support downloading all products from a creator's shop.
  - Save Collection info when downloading posts; enable browsing posts by collection.
  - Add search functionality in Browse.
  - Save post tags; enable filtering posts by tag.
  - Add `Media thumbnails` option to `Include -> General` tab.
- Centralize URL normalization ([@wallstop](https://github.com/wallstop) - [#36](https://github.com/patrickkfkan/patreon-dl-gui/pull/36))

v2.5.0
- Update `patreon-dl` library to v3.4.0
  - Fix YouTube download error ([#31](https://github.com/patrickkfkan/patreon-dl-gui/issues/31))
  - Fix "no posts found" on "cw" pages ([#30](https://github.com/patrickkfkan/patreon-dl-gui/issues/30))
  - [Full changelog](https://github.com/patrickkfkan/patreon-dl?tab=readme-ov-file#changelog)
- New settings in "Other" tab:
  - Path to Deno
  - Max video resolution

v2.4.2
- Update `patreon-dl` library to v3.3.1
  - Fix YouTube download error ([#28](https://github.com/patrickkfkan/patreon-dl-gui/issues/28))
  - Browse: add next / previous links to post page
  - Some DB optimizations
  - [Full changelog](https://github.com/patrickkfkan/patreon-dl#changelog)
- Fix target identification sometimes fail for custom-domain pages

v2.4.1
- Update `patreon-dl` library to v3.2.1
  - Fix log file path sanitization returning invalid path in some cases on Windows, causing download process to fail right at the beginning.
- Fix target identification error when proxy is used ([#24](https://github.com/patrickkfkan/patreon-dl-gui/issues/24))


v2.4.0
- Update `patreon-dl` library to v3.2.0
- Fix target identification issues with "cw" ([#22](https://github.com/patrickkfkan/patreon-dl-gui/issues/22)) and custom-domain pages
- Change default output directory to `<HOME_DIR>/patreon-dl` ([@Anthonyy232](https://github.com/Anthonyy232) - [#19](https://github.com/patrickkfkan/patreon-dl-gui/issues/19))
- Add "yt-dlp args" input to Vimeo helper script options
- Fix cookies not being fetched completely

v2.3.0
- Update `patreon-dl` library to v3.1.0
- If you got hit by Cloudflare verification loop, this should now be fixed.
- Add web browser settings with:
  - option to clear session data
  - option to set a custom user agent (mainly for debugging purpose - do not use unless you know what you're doing)
- Add reload button to web browser
- On Windows, Start Menu folder should now have the correct name "patreon-dl-gui".
- Add server console for managing servers providing access to downloaded content

v2.2.0
- Update `patreon-dl` library to v3.0.0
- Bug-fixes:
  - "Browser not secure" message / disabled sign-in button for Google account sign-ins
  - Downloading from creators without vanity ([#4](https://github.com/patrickkfkan/patreon-dl-gui/issues/4))
  - "Shell not supported" error when running on macOS ([#6](https://github.com/patrickkfkan/patreon-dl-gui/issues/6))
  - "403 - Forbidden" errors when downloading Patreon-hosted videos ([#8](https://github.com/patrickkfkan/patreon-dl-gui/issues/8))
  - Values inserted through textbox insertion links not persisting ([#9](https://github.com/patrickkfkan/patreon-dl-gui/issues/9))
- Vimeo helper script: fallback to embed URL if player URL fails to download

v2.1.0
- Update `patreon-dl` library to v2.4.2 (mainly fixes YouTube download issues)
- Fix compatibility with Node JS v23 ([#2](https://github.com/patrickkfkan/patreon-dl-gui/issues/2))
- Simplify downloading embedded Vimeo videos through helper script

v2.0.0
- Major UI overhaul: web browser is now embedded into the main window
- Remove the need to download web browser dependency
- One-click to apply proxy settings to web browser session
- Add option to connect to YouTube acount for embedded YouTube videos
- File logger is disabled by default
- Bugfixes

v1.0.0
- Initial release

## License

MIT