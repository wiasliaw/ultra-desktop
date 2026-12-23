import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

function Card({ className, ...props }: ComponentProps<'section'>) {
  return <section data-slot="card" className={cn('flex flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground', className)} {...props} />
}

function CardTitle({ className, ...props }: ComponentProps<'h4'>) {
  return <h4 data-slot="card-title" className={cn('text-[15px] leading-snug font-semibold', className)} {...props} />
}

export { Card, CardTitle }
