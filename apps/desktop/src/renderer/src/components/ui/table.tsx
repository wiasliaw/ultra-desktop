import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

function Table({ className, ...props }: ComponentProps<'table'>) {
  return (
    <div data-slot="table-container" className="scroll-thin w-full overflow-x-auto">
      <table data-slot="table" className={cn('w-full border-collapse text-[13px]', className)} {...props} />
    </div>
  )
}

function TableHeader(props: ComponentProps<'thead'>) {
  return <thead data-slot="table-header" {...props} />
}

function TableBody({ className, ...props }: ComponentProps<'tbody'>) {
  return <tbody data-slot="table-body" className={cn('[&_tr:last-child]:border-0', className)} {...props} />
}

function TableRow({ className, ...props }: ComponentProps<'tr'>) {
  return <tr data-slot="table-row" className={cn('border-b', className)} {...props} />
}

function TableHead({ className, ...props }: ComponentProps<'th'>) {
  return <th data-slot="table-head" className={cn('h-8 pr-3 text-left text-xs font-medium whitespace-nowrap text-muted-foreground last:pr-0', className)} {...props} />
}

function TableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td data-slot="table-cell" className={cn('py-2 pr-3 align-middle last:pr-0', className)} {...props} />
}

export { Table, TableBody, TableCell, TableHead, TableHeader, TableRow }
