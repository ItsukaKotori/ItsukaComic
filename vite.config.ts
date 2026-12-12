import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'

function devCspPlugin(): Plugin {
  return {
    name: 'dev-csp-websocket',
    transformIndexHtml(html) {
      return html.replace(/(connect-src\s+[^;"]*)/, '$1 ws://localhost:1420')
    }
  }
}

export default defineConfig(({ command }) => ({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react(), tailwindcss(), ...(command === 'serve' ? [devCspPlugin()] : [])],
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@renderer': resolve(__dirname, 'src/renderer/src')
    }
  },
  server: {
    port: 1420,
    strictPort: true
  },
  build: {
    outDir: '../../dist',
    emptyOutDir: true
  }
}))
