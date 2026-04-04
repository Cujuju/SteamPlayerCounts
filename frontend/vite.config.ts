import { defineConfig } from 'vite'
import solid from 'vite-plugin-solid'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [
    solid(),
    tailwindcss(),
  ],
  // Inject build version (package version + timestamp) at compile time
  define: {
    __APP_VERSION__: JSON.stringify(
      `${process.env.npm_package_version}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`,
    ),
  },
  server: {
    port: 3000,
    // Proxy API calls to the Python backend during development
    proxy: {
      '/api': {
        target: 'http://localhost:5665',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
  },
})
