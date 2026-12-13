import { cva } from 'class-variance-authority'

export const buttonStyles = cva(
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 font-medium text-sm transition-colors duration-150',
  {
    variants: {
      variant: {
        primary: 'bg-brand text-on-brand hover:bg-brand/90',
        secondary: 'border border-rule-strong text-ink hover:bg-tint',
        quiet: 'text-brand underline-offset-4 hover:underline',
      },
    },
    defaultVariants: { variant: 'secondary' },
  },
)
