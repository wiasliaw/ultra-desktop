export const SERVER_SCHEME = 'server'

// Each server has a session of its own, so each one can have the same address.
export const SERVER_PAGE_URL = `${SERVER_SCHEME}://page/`

// The page allows no source at all, so a program cannot load or evaluate more
// code. The main process runs the program in the page.
export const SERVER_CSP = "default-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts"
