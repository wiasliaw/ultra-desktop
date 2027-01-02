export function Welcome({ hasConnectors }: { hasConnectors: boolean }) {
  return (
    <div className="flex flex-1 items-center justify-center px-6 pb-16">
      <div className="flex max-w-md flex-col items-center gap-2 text-center">
        <h2 className="text-2xl font-semibold tracking-tight">What do you want to build?</h2>
        <p className="text-sm leading-6 text-muted-foreground">
          {hasConnectors
            ? 'Ask for a tool that reads and writes the data in your connectors.'
            : 'Connect an MCP server on the Connectors page. Then ask for a tool that reads and writes its data.'}
        </p>
      </div>
    </div>
  )
}
