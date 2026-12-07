import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'

const require = createRequire(import.meta.url)

// The site's content lives in ../../docs so the write-up and the repo's docs are one source.
// This folder only holds the generator, theme and build config.
export default withMermaid(
  defineConfig({
    srcDir: '../../docs',
    srcExclude: ['**/README.md', '**/_*.md'],
    title: 'Dímelo',
    description: 'How I built and deployed a spoken Spanish trainer on Render Workflows, Postgres and Express.',
    lang: 'en-US',
    cleanUrls: true,
    // Tutorials link to the local dev server; every other dead link still fails the build.
    ignoreDeadLinks: 'localhostLinks',
    lastUpdated: true,
    head: [['link', { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' }]],
    themeConfig: {
      logo: '/favicon.svg',
      nav: [
        { text: 'Tutorial', link: '/tutorial/' },
        { text: 'Build log', link: '/journey' },
        { text: 'Friction log', link: '/friction-log' },
      ],
      sidebar: [
        {
          text: 'Tutorial',
          items: [
            { text: 'Overview', link: '/tutorial/' },
            { text: '1. Scaffold the repo', link: '/tutorial/01-scaffold' },
            { text: '2. Vocab schema and facts', link: '/tutorial/02-schema' },
            { text: '3. Background grading with Workflows', link: '/tutorial/03-workflows' },
            { text: '4. Deploy with a Blueprint', link: '/tutorial/04-deploy' },
          ],
        },
        {
          text: 'Behind the scenes',
          items: [
            { text: 'Build log', link: '/journey' },
            { text: 'Friction log', link: '/friction-log' },
            { text: 'Testing', link: '/testing' },
          ],
        },
      ],
      outline: { level: [2, 3] },
      search: { provider: 'local' },
      footer: {
        message: 'Built on Render: Web Service, Workflows, Postgres and this Static Site.',
      },
    },
    mermaid: {},
    // docs/ sits outside this app, so resolve Vue from this app's node_modules.
    vite: {
      build: { chunkSizeWarningLimit: 2000 }, // mermaid is large, and that's fine for docs
      resolve: {
        dedupe: ['vue'],
        alias: [
          { find: /^vue$/, replacement: dirname(require.resolve('vue/package.json')) },
          { find: /^vue\/server-renderer$/, replacement: require.resolve('vue/server-renderer') },
        ],
      },
    },
  }),
)
