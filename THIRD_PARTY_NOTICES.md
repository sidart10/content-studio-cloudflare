# Third-Party Notices

Content Studio (Cloudflare Workers Companion App) is licensed under the GNU Affero General Public License v3.0 (`AGPL-3.0-only`); see [LICENSE](LICENSE) and [LICENSE.md](LICENSE.md).

## Bundled Third-Party Frontend Assets

### Cytoscape.js (`public/vendor/cytoscape.esm.min.js`) — MIT License

Licensed under the MIT License; original notice from `public/vendor/cytoscape.LICENSE.txt` preserved verbatim below:

```text
Copyright (c) 2016-2026, The Cytoscape Consortium.

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the “Software”), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Development & Runtime Dependencies (Installed Separately via npm)

Development, build, and test packages declared in `package.json` — including Cloudflare tooling (`wrangler`, `@cloudflare/workers-types`, `@cloudflare/vitest-plugin`), Vitest/Vite (`vitest`, `@vitest/runner`, `@vitest/snapshot`), and TypeScript — are installed separately via npm under their respective MIT and Apache-2.0 licenses.
