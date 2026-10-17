import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 后端本地 dev 端口(可用 VITE_API_BASE 覆盖)
const apiTarget = process.env.VITE_API_BASE || 'http://127.0.0.1:8787'

export default defineConfig({
  plugins: [vue()],
  base: './',
  resolve: {
    alias: {
      '@': new URL('./src', import.meta.url).pathname,
    },
  },
  server: {
    port: 5173,
    host: '0.0.0.0',
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        // 支持 Range / 流式,不要缓冲
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader('Accept-Encoding', 'identity')
          })
        },
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
  },
})
