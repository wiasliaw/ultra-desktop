import { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const plugins = [remarkGfm]

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown selectable">
      <ReactMarkdown
        remarkPlugins={plugins}
        components={{
          a: ({ children, href }) => <span title={href}>{children}</span>,
          img: ({ alt }) => <span>{alt}</span>
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
