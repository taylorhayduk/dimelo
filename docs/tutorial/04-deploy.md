# 4. Deploy with a Blueprint <Status state="next" />

One `render.yaml` describes every service, so a fresh fork deploys with a single click. This tutorial site is one of those services: a Static Site that builds from the repo's `docs/` folder.

::: tip Coming next
This step hasn't been built yet.
:::

## The static site entry

This is the block that deploys the page you're reading:

```yaml
- type: web
  runtime: static
  name: dimelo-docs
  rootDir: apps/site            # monorepo: commands run from here
  buildCommand: npm ci && npm run build
  staticPublishPath: .vitepress/dist
  buildFilter:
    paths:                      # always relative to the repo root
      - apps/site/**
      - docs/**                 # content lives outside rootDir, so list it here
```

The content lives in `docs/` at the repo root, outside the site's root directory. Native runtimes can still read files outside `rootDir` at build time, but changes there won't trigger a deploy on their own, so `docs/**` goes in the build filter.

<Screenshot name="blueprint-sync" caption="Blueprint sync creating every service" />
<Screenshot name="first-green-deploy" caption="The first green deploy" />
