# apps/site

The "How I built and deployed this" tutorial, as a VitePress static site. Content lives in the repo-root [`docs/`](../../docs) folder; this app only holds the generator, theme and build config.

```bash
npm ci
npm run dev      # http://localhost:5173
npm run build    # outputs .vitepress/dist
```

Writing conventions for `docs/`:

- Plain Markdown. VitePress components are available in any page.
- Screenshot placeholders: `<Screenshot name="blueprint-sync" caption="Blueprint sync in the dashboard" />`. It shows a dashed placeholder until `docs/public/screenshots/blueprint-sync.png` exists, so a missing image never breaks the build.
- Step status badges: `<Status state="done" />`, `wip` or `next`.
- New pages need a sidebar entry in `.vitepress/config.mts`.
