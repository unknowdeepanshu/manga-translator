import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: 'Koma',
    short_name: 'Koma',
    description: 'Manga translator',
    permissions: ['storage', 'activeTab', 'downloads'],
    host_permissions: ['<all_urls>'],
    // The in-page Koma mark is an <img> inside the page's Shadow DOM, so the
    // packaged PNG icons must be readable from web pages.
    web_accessible_resources: [
      { resources: ['icons/*.png'], matches: ['<all_urls>'] },
    ],
  },
});
