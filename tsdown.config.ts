import { defineConfig } from 'tsdown'

// Standalone-repo build config: same effective configuration the dsh-web monorepo produced
// for this host-only package via shared/tsdown.client.ts clientLibraryConfig (no browser half).
export default defineConfig({
  name: '@linxin666/dsh-msys-bash',
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
  // Cordis resolves from the DSH profile tree; its .ts-suffixed declaration imports require an external import.
  external: [
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-agent',
    '@deepseek-ai/dsh-sandbox',
    '@deepseek-ai/dsh-subprocess',
    '@deepseek-ai/dsh-tools',
  ],
})
