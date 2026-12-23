/** The artifact that the fake agent builds in the specs and screenshots: what a careful agent would write with the kit. */
export const NOTES_BOARD = {
  title: 'Notes board',
  tools: [
    { connector: 'notes', tool: 'list_notes' },
    { connector: 'notes', tool: 'create_note' }
  ],
  html: `
<header class="row">
  <h1 class="grow">Notes</h1>
  <span class="badge" id="count"></span>
  <button class="ghost" id="refresh" type="button">Refresh</button>
</header>

<form id="add" class="card">
  <h2>New note</h2>
  <label>Title <input name="title" required placeholder="What is it about?"></label>
  <label>Details <textarea name="body" rows="3" placeholder="Optional"></textarea></label>
  <div class="row">
    <button id="submit">Add note</button>
    <span class="muted" id="hint"></span>
  </div>
</form>

<p role="status" id="status" class="success"></p>
<p role="alert" id="error"></p>

<ul class="list" id="notes" aria-label="Notes"></ul>

<script>
  const $ = (id) => document.getElementById(id)

  function render(notes) {
    $('count').textContent = notes.length === 1 ? '1 note' : notes.length + ' notes'
    $('notes').replaceChildren(...notes.slice().reverse().map((note) => {
      const item = document.createElement('li')
      const title = document.createElement('strong')
      title.textContent = note.title
      item.append(title)
      if (note.body) {
        const body = document.createElement('p')
        body.className = 'muted'
        body.textContent = note.body
        item.append(body)
      }
      return item
    }))
  }

  async function refresh() {
    $('error').textContent = ''
    try {
      const { data } = await ultra.callTool('notes', 'list_notes')
      render(data.notes)
    } catch (error) {
      $('error').textContent = error.message
    }
  }

  $('refresh').addEventListener('click', refresh)

  $('add').addEventListener('submit', async (event) => {
    const form = event.target
    const values = new FormData(form)
    $('submit').setAttribute('aria-busy', 'true')
    $('submit').disabled = true
    $('status').textContent = ''
    $('error').textContent = ''
    try {
      const { data } = await ultra.callTool('notes', 'create_note', { title: values.get('title'), body: values.get('body') })
      $('status').textContent = 'Added \\u201c' + data.title + '\\u201d as note #' + data.id + '.'
      form.reset()
      await refresh()
    } catch (error) {
      $('error').textContent = error.message
    } finally {
      $('submit').removeAttribute('aria-busy')
      $('submit').disabled = false
    }
  })

  refresh()
</script>`
}
