import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// The GitHub Pages build serves the app from /disaster-ops/ (set by .github/workflows/pages.yml);
// everything else, including `npm run dev`, serves it from the root.
export default defineConfig({
  base: process.env.PAGES_BASE || '/',
  plugins: [react()],
})
