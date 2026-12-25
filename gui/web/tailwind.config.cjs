const defaultTheme = require("tailwindcss/defaultTheme");

const withAlpha = (token) => `hsl(var(${token}) / <alpha-value>)`;

const sansStack = ["Inter", "system-ui", "-apple-system", ...defaultTheme.fontFamily.sans];
const monoStack = [
  "JetBrains Mono",
  "ui-monospace",
  "SFMono-Regular",
  "Menlo",
  "Monaco",
  "Consolas",
  ...defaultTheme.fontFamily.mono,
];

/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{js,jsx,ts,tsx}", "../../packages/ui/src/**/*.{js,jsx}"],
  theme: {
    screens: {
      sm: "520px",
      md: "820px",
      lg: "1100px",
      xl: "1280px",
      "2xl": "1536px",
    },
    extend: {
      colors: {
        border: withAlpha("--tw-border"),
        hard: withAlpha("--tw-hard"),
        ring: withAlpha("--tw-ring"),
        background: withAlpha("--tw-background"),
        foreground: withAlpha("--tw-foreground"),
        secondary: withAlpha("--tw-secondary"),
        brand: {
          DEFAULT: withAlpha("--tw-brand"),
          foreground: withAlpha("--tw-brand-foreground"),
        },
        tertiary: withAlpha("--tw-tertiary"),
        muted: {
          DEFAULT: withAlpha("--tw-muted"),
          foreground: withAlpha("--tw-muted-foreground"),
        },
        primary: withAlpha("--tw-primary"),
        popover: withAlpha("--tw-popover"),
        card: {
          DEFAULT: withAlpha("--tw-card"),
          foreground: withAlpha("--tw-card-foreground"),
        },
        destructive: {
          DEFAULT: withAlpha("--tw-destructive"),
          foreground: withAlpha("--tw-destructive-foreground"),
        },
        success: withAlpha("--tw-success"),
        warning: withAlpha("--tw-warning"),
        info: withAlpha("--tw-info"),
      },
      borderWidth: {
        DEFAULT: "1px",
      },
      borderRadius: {
        sm: "calc(var(--radius) - 4px)",
        md: "calc(var(--radius) - 2px)",
        lg: "var(--radius)",
        xl: "calc(var(--radius) + 4px)",
        "2xl": "calc(var(--radius) + 8px)",
      },
      fontFamily: {
        sans: sansStack,
        mono: monoStack,
      },
      fontSize: {
        xs: ["0.75rem", { lineHeight: "1rem", letterSpacing: "0em" }],
        sm: ["0.8125rem", { lineHeight: "1.25rem", letterSpacing: "0em" }],
        base: ["0.875rem", { lineHeight: "1.5rem", letterSpacing: "0em" }],
        lg: ["1rem", { lineHeight: "1.5rem", letterSpacing: "-0.005em" }],
        xl: ["1.125rem", { lineHeight: "1.5rem", letterSpacing: "-0.01em" }],
        "2xl": ["1.375rem", { lineHeight: "1.75rem", letterSpacing: "-0.015em" }],
        "3xl": ["1.875rem", { lineHeight: "2.25rem", letterSpacing: "-0.02em" }],
        "4xl": ["2.5rem", { lineHeight: "1.1", letterSpacing: "-0.025em" }],
        "5xl": ["3.5rem", { lineHeight: "1", letterSpacing: "-0.03em" }],
      },
      fontWeight: {
        normal: "400",
        medium: "500",
        semibold: "600",
        bold: "600",
        black: "700",
      },
      boxShadow: {
        "subtle-xs": "var(--shadow-subtle-xs)",
        "subtle-sm": "var(--shadow-subtle-sm)",
        "subtle-md": "var(--shadow-subtle-md)",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};
