/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        "cadence-bg": "#0b0f19",
        "cadence-surface": "#111827",
        "cadence-elevated": "#1f2937",
        "cadence-border": "#374151",
        "cadence-primary": "#06b6d4",
        "cadence-accent": "#14b8a6",
      },
    },
  },
  plugins: [],
};
