import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL
const base =
  process.env.VITE_BASE ||
  (process.env.VERCEL_ENV === 'production' && vercelHost ? `https://${vercelHost}/` : '/')

export default defineConfig({
  base,
  plugins: [vue()],
})
