/** A second artifact for the specs and screenshots: a table with a control in every row, a filter and a summary. */
export const TASK_TRIAGE = {
  title: 'Task triage',
  tools: [
    { connector: 'tasks', tool: 'list_tasks' },
    { connector: 'tasks', tool: 'update_task' }
  ],
  html: `
<header class="row">
  <h1 class="grow">Tasks</h1>
  <span class="muted" id="summary" role="status"></span>
</header>

<input id="filter" type="search" placeholder="Filter by title or owner" aria-label="Filter tasks">
<p role="alert" id="error"></p>

<table aria-label="Tasks">
  <thead><tr><th>Title</th><th>Owner</th><th>Status</th></tr></thead>
  <tbody id="rows"></tbody>
</table>
<p class="muted" id="empty" hidden>No task matches the filter.</p>

<style>
  tr.done td:not(:last-child) { color: var(--muted-foreground); text-decoration: line-through; }
  td:last-child, th:last-child { width: 7.5rem; padding-right: 0; }
  td { vertical-align: middle; }
</style>

<script>
  const $ = (id) => document.getElementById(id)
  let tasks = []

  function render() {
    const open = tasks.filter((task) => task.status === 'open').length
    $('summary').textContent = open + ' open \\u00b7 ' + (tasks.length - open) + ' done'
    const query = $('filter').value.trim().toLowerCase()
    const shown = tasks.filter((task) => (task.title + ' ' + task.owner).toLowerCase().includes(query))
    $('empty').hidden = shown.length > 0
    $('rows').replaceChildren(...shown.map((task) => {
      const row = document.createElement('tr')
      row.className = task.status
      const status = document.createElement('select')
      status.setAttribute('aria-label', 'Status of ' + task.title)
      for (const value of ['open', 'done']) status.add(new Option(value === 'open' ? 'Open' : 'Done', value, false, value === task.status))
      status.addEventListener('change', () => setStatus(task, status))
      const cells = [task.title, task.owner, status].map((content) => {
        const cell = document.createElement('td')
        cell.append(content)
        return cell
      })
      row.append(...cells)
      return row
    }))
  }

  async function setStatus(task, control) {
    control.disabled = true
    $('error').textContent = ''
    try {
      const { data } = await ultra.callTool('tasks', 'update_task', { id: task.id, status: control.value })
      task.status = data.status
    } catch (error) {
      $('error').textContent = error.message
    }
    render()
  }

  $('filter').addEventListener('input', render)

  ultra.callTool('tasks', 'list_tasks').then(({ data }) => {
    tasks = data.tasks
    render()
  }, (error) => { $('error').textContent = error.message })
</script>`
}
