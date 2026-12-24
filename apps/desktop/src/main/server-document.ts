export const SERVER_SCHEME = 'server'

// Each server has a session of its own, so each one can have the same address.
export const SERVER_PAGE_URL = `${SERVER_SCHEME}://page/`

// The Worker that runs the program inherits this policy. No source is allowed,
// so neither the page nor the Worker can load anything. The kit of the Worker
// removes each way to evaluate code and then evaluates the program once.
export const SERVER_CSP = "default-src 'none'; script-src 'unsafe-eval'; worker-src blob:; form-action 'none'; base-uri 'none'; sandbox allow-scripts"
