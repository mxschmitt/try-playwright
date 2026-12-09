import { execSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import packageJSON from './package.json'
import { storyTypes } from './playwright/gallery/storyTypes'

if (!process.env.VITE_GIT_SHA) {
  try {
    const repoRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
    process.env.VITE_GIT_SHA = execSync('git rev-parse HEAD', {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim()
  } catch {
    // Leave unset for environments without git (the footer hides itself).
  }
}

// https://vitejs.dev/config/
const frontendRoot = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  plugins: [
    {
      name: 'browser-local-html',
      transformIndexHtml(html) {
        if (process.env.VITE_LOCAL_ONLY !== '1') return html
        return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,
          script => script.includes('type="module"') ? script : '')
      },
    },
    react(),
    storyTypes({
      prefix: packageJSON.name,
      src: path.resolve(frontendRoot, 'src'),
      outFile: path.resolve(frontendRoot, 'playwright/gallery/stories.d.ts'),
    }),
  ],
  preview: {
    host: '127.0.0.1',
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  define: {
    'process.env': {}
  },
  server: {
    host: '127.0.0.1',
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    proxy: {
      '/service/': 'https://try.playwright.tech',
      '/file-uploads/': 'https://try.playwright.tech'
    }
  }
})
