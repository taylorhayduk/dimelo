import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'
import { fileURLToPath } from 'node:url'

// Resolve to the ESM entry points in this app's node_modules. CJS entries (what
// require.resolve returns) pull in the Vue compiler, and from docs/ its deps then
// resolve against the monorepo root's node_modules, which hold different versions.
const esm = (id: string) => fileURLToPath(import.meta.resolve(id))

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
        { text: 'How I built it', link: '/how-i-built-it' },
        { text: 'Tutorial', link: '/tutorial/' },
        { text: 'Build log', link: '/journey' },
        { text: 'Friction log', link: '/friction-log' },
      ],
      sidebar: [
        {
          text: 'The write-up',
          items: [
            { text: 'How I built Dímelo on Render', link: '/how-i-built-it' },
            { text: 'Friction log highlights', link: '/how-i-built-it#friction-log-highlights' },
          ],
        },
        {
          text: 'Tutorial',
          items: [
            { text: 'Overview', link: '/tutorial/' },
            { text: '1. Scaffold the repo', link: '/tutorial/01-scaffold' },
            { text: '2. Schema: one ledger of facts', link: '/tutorial/02-schema' },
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
            { text: 'Ledger design', link: '/ledger-design' },
            { text: 'Speech and grading providers', link: '/providers' },
            { text: 'The Taylor style guide', link: '/style-guide' },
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
    // docs/ sits outside this app, so pin Vue and its deps to this app's node_modules.
    vite: {
      build: { chunkSizeWarningLimit: 2000 }, // mermaid is large, and that's fine for docs
      resolve: {
        dedupe: ['vue'],
        alias: [
          { find: /^vue$/, replacement: esm('vue') },
          { find: /^vue\/server-renderer$/, replacement: esm('vue/server-renderer') },
        ],
      },
      // When the monorepo root has its own node_modules (vitest brings estree-walker v3),
      // the SSR render step loads that copy instead of the v2 that Vue expects. Bundle it.
      ssr: { noExternal: ['estree-walker'] },
    },
  }),
)
