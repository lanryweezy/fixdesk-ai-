/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './index.html',
    './index.tsx',
    './App.tsx',
    './components/**/*.{ts,tsx}',
    './services/**/*.{ts,tsx}',
    './src/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
      colors: {
        'brand-primary': '#18181B',
        'brand-secondary': '#27272A',
        'brand-accent': '#2563EB',
        canvas: '#FAF9F7',
        hairline: '#E6E5E0',
        slate: {
          950: '#09090B',
        },
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
};
