// Tailwind CDN theme (loaded right after https://cdn.tailwindcss.com)
tailwind.config = {
  theme: {
    extend: {
      colors: {
        ink: { 950: '#070B18', 900: '#0B1020', 800: '#111936', 700: '#1A2448', 600: '#26335C', 300: '#8E9AC4', 200: '#B9C2E4' },
        star: '#FFB84D',
        aqua: '#3DDBC0',
        nova: '#FF5C6C',
        iris: '#8B7CFF',
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
    },
  },
};
