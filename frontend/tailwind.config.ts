import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#080A0F",
        panel: "#111620",
        line: "#273142",
        signal: "#E50914",
        cyan: "#43D6C9",
        amber: "#F7B955"
      },
      boxShadow: {
        glow: "0 0 40px rgba(229, 9, 20, 0.22)"
      }
    },
  },
  plugins: [],
};

export default config;
