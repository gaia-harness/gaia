---
type: dependency
status: active
package: node-html-parser
role: html-parsing
created: 2026-11-04
updated: 2026-12-23
tags: [dependency, testing]
---

# node-html-parser

Dev-only HTML parser. It reads rendered markup in real-server Playwright tests that use the `request` fixture, so a test reads a server-rendered page's markup with no browser page.

Used by `apps/web/.playwright/html.ts`, whose `parseHtml` returns the parsed nodes and holds no assertions. `apps/web/.playwright/e2e/route-status.spec.ts` uses it in request-only checks.
