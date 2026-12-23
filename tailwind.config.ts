import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
    // src/lib содержит мапы Tailwind-классов (knowledge/icons.ts:
    // COLOR_DOT_BG/COLOR_TEXT/COLOR_TINT_BG → bg-rose-500 и т.д.).
    // Без этого пути JIT не видит литералы и не генерирует правила —
    // в picker'е оставались видны только bg-brand и подобные классы,
    // которые встречаются в /app или /components.
    "./src/lib/**/*.{ts,tsx}",
  ],
  theme: {
  	extend: {
  		colors: {
  			background: 'hsl(var(--background))',
  			foreground: 'hsl(var(--foreground))',
  			card: {
  				DEFAULT: 'hsl(var(--card))',
  				foreground: 'hsl(var(--card-foreground))'
  			},
  			popover: {
  				DEFAULT: 'hsl(var(--popover))',
  				foreground: 'hsl(var(--popover-foreground))'
  			},
  			primary: {
  				DEFAULT: 'hsl(var(--primary))',
  				foreground: 'hsl(var(--primary-foreground))'
  			},
  			brand: {
  				// Заливка: кнопки, рамки, фокус, подложки bg-brand/N, графики.
  				DEFAULT: 'hsl(var(--brand))',
  				foreground: 'hsl(var(--brand-foreground))',
  				// Заливка кнопки при наведении: темнее brand, белый текст ≥ 4,5:1.
  				hover: 'hsl(var(--brand-hover))'
  			},
  			secondary: {
  				DEFAULT: 'hsl(var(--secondary))',
  				foreground: 'hsl(var(--secondary-foreground))'
  			},
  			muted: {
  				DEFAULT: 'hsl(var(--muted))',
  				foreground: 'hsl(var(--muted-foreground))'
  			},
  			accent: {
  				DEFAULT: 'hsl(var(--accent))',
  				foreground: 'hsl(var(--accent-foreground))'
  			},
  			destructive: {
  				DEFAULT: 'hsl(var(--destructive))',
  				foreground: 'hsl(var(--destructive-foreground))'
  			},
  			border: 'hsl(var(--border))',
  			input: 'hsl(var(--input))',
  			ring: 'hsl(var(--ring))',
  			chart: {
  				'1': 'hsl(var(--chart-1))',
  				'2': 'hsl(var(--chart-2))',
  				'3': 'hsl(var(--chart-3))',
  				'4': 'hsl(var(--chart-4))',
  				'5': 'hsl(var(--chart-5))'
  			},
  			sidebar: {
  				DEFAULT: 'hsl(var(--sidebar-background))',
  				foreground: 'hsl(var(--sidebar-foreground))',
  				primary: 'hsl(var(--sidebar-primary))',
  				'primary-foreground': 'hsl(var(--sidebar-primary-foreground))',
  				accent: 'hsl(var(--sidebar-accent))',
  				'accent-foreground': 'hsl(var(--sidebar-accent-foreground))',
  				border: 'hsl(var(--sidebar-border))',
  				ring: 'hsl(var(--sidebar-ring))'
  			}
  		},
  		// `text-brand` (и hover:/group-hover: варианты) берёт текстовый оттенок
  		// --brand-text, а не заливку --brand: заливка как цвет текста не
  		// дотягивает до WCAG AA на светлых поверхностях и на синей подложке.
  		// Остальные brand-утилиты (bg-, border-, ring-, fill-, stroke-…) берут
  		// --brand. Слияние глубокое: text-brand-foreground остаётся.
  		textColor: {
  			brand: {
  				DEFAULT: 'hsl(var(--brand-text))'
  			},
  			// То же для красного: `text-destructive` — текстовый оттенок.
  			destructive: {
  				DEFAULT: 'hsl(var(--destructive-text))'
  			}
  		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)'
  		},
  		fontFamily: {
  			sans: ['var(--font-inter)', 'ui-sans-serif', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
  		},
  		fontSize: {
  			'heading-lg':     ['40px', { lineHeight: '48px' }],
  			'heading-md':     ['32px', { lineHeight: '40px' }],
  			'heading-sm':     ['24px', { lineHeight: '32px' }],
  			'text-md':        ['16px', { lineHeight: '24px' }],
  			'text-small':     ['14px', { lineHeight: '22px' }],
  			'text-xs-custom': ['12px', { lineHeight: '20px' }],
  		},
  	}
  },
  plugins: [],
};

export default config;
