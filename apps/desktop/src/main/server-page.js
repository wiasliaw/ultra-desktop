// Runs in the page of a server and starts the Worker that runs the program.
// The program cannot reach this page. Only one answer for each request goes
// from here to the main process, so its size is checked here.
(workerKit, maxAnswerLength) => {
  const worker = new Worker(URL.createObjectURL(new Blob([workerKit])))
  const checked = ({ ok, json, message }) => {
    if (!ok) return { ok: false, message: String(message).slice(0, 1_000) }
    if (json !== undefined && json.length > maxAnswerLength) return { ok: false, message: `The answer is longer than ${maxAnswerLength} characters.` }
    return { ok: true, json }
  }
  window.ask = (request) =>
    new Promise((resolve) => {
      worker.onmessage = ({ data }) => resolve(checked(data))
      // Only the kit gets here. It handles each error of the program itself.
      worker.onerror = ({ message }) => resolve({ ok: false, message })
      worker.postMessage(request)
    })
}
