// The plugin in electron.vite.config.ts makes these modules.
declare module '*?script' {
  const code: string
  export default code
}
