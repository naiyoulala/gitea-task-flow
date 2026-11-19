import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'

export async function startMock() {
  const password = randomBytes(24).toString('hex')
  const user = { id: 1, login: 'tester', full_name: '测试用户' }
  const repos = ['team/one', 'team/two', 'team/hidden'].map((full_name, i) => ({ id: i + 1, full_name, name: full_name.split('/')[1],
    owner: user, has_issues: true, archived: false, permissions: { admin: true, push: true, pull: true } }))
  const stores = new Map(), files = new Map(), flags = {}
  let baseUrl, seq = 100
  const stamp = () => new Date().toISOString()
  function makeIssue(repo, number, title) {
    return { id: repo.id * 1000 + number, number, title, body: '', state: 'open', user, project_id: 0, milestone: null,
      labels: [], assignees: [], due_date: null, created_at: stamp(), updated_at: stamp(), content_version: 1,
      comments: 0, assets: [], html_url: baseUrl + '/' + repo.full_name + '/issues/' + number }
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, baseUrl)
    const send = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)) }
    const list = rows => {
      if (flags.failList && url.pathname.endsWith('/issues')) return send({}, 503)
      const page = Number(url.searchParams.get('page') || 1), limit = Number(url.searchParams.get('limit') || 50)
      res.setHeader('X-Total-Count', String(rows.length)); send(rows.slice((page - 1) * limit, page * limit))
    }
    try {
      const login = Buffer.from((req.headers.authorization || '').slice(6), 'base64').toString()
      const viewer = login === 'other:' + password ? { ...user, id: 2, login: 'other' } : user
      if (login !== viewer.login + ':' + password) return send({}, 401)
      if (url.pathname === '/api/v1/user') return send(viewer)
      if (url.pathname === '/api/v1/user/repos') return list(repos)
      if (url.pathname.startsWith('/attachments/')) {
        const file = files.get(url.pathname.split('/').pop())
        if (!file) return send({}, 404)
        res.writeHead(200, { 'Content-Type': file.type }); return res.end(file.bytes)
      }
      const match = /^\/api\/v1\/repos\/(team\/[^/]+)(?:\/(.*))?$/.exec(url.pathname)
      const repo = repos.find(r => r.full_name === match?.[1])
      if (!repo) return send({}, 404)
      const store = stores.get(repo.full_name), path = (match[2] || '').split('/'), [kind, rawId, action] = path
      const id = Number(rawId), method = req.method
      if (!kind) return send(repo)
      if (kind === 'assignees') return send([viewer])
      let body = {}
      if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
        const chunks = []; for await (const chunk of req) chunks.push(chunk)
        const bytes = Buffer.concat(chunks)
        if (action === 'assets') {
          if (flags.failUpload) { flags.failUpload = false; return send({}, 503) }
          const form = await new Response(bytes, { headers: { 'Content-Type': req.headers['content-type'] } }).formData()
          const file = form.get('attachment'), uuid = randomUUID()
          const asset = { id: ++seq, uuid, name: file.name, size: file.size, type: file.type, browser_download_url: baseUrl + '/attachments/' + uuid }
          files.set(uuid, { bytes: Buffer.from(await file.arrayBuffer()), type: file.type })
          const issue = store.issues.find(i => i.number === id)
          issue.assets.push(asset); issue.content_version++
          return send(asset, 201)
        }
        if (bytes.length) body = JSON.parse(bytes)
      }
      if (['projects', 'milestones', 'labels'].includes(kind)) {
        const rows = store[kind]
        if (!id && method === 'GET') return list(rows)
        if (!id) {
          const record = { id: ++seq, description: '', ...body, ...(kind === 'projects' ? { is_closed: false } : kind === 'milestones' ? { state: 'open' } : {}) }
          rows.push(record); return send(record, 201)
        }
        const record = rows.find(r => r.id === id)
        if (!record) return send({}, 404)
        if (action) record.is_closed = action === 'close'
        if (method === 'PATCH') Object.assign(record, body)
        return send(record)
      }
      if (kind !== 'issues') return send({}, 404)
      if (rawId === 'comments') {
        const comments = [...store.comments.values()].find(rows => rows.some(c => c.id === Number(action)))
        const index = comments?.findIndex(c => c.id === Number(action))
        if (!comments || index < 0) return send({}, 404)
        if (method === 'DELETE') {
          const parent = store.issues.find(i => store.comments.get(i.number) === comments)
          comments.splice(index, 1); parent.comments = comments.length
          res.writeHead(204); return res.end()
        }
        Object.assign(comments[index], body); return send(comments[index])
      }
      if (!id && method === 'GET') return list(store.issues.filter(i => ['all', i.state].includes(url.searchParams.get('state') || 'open')))
      const creating = !id && method === 'POST'
      const record = creating ? makeIssue(repo, ++seq, body.title) : store.issues.find(i => i.number === id)
      if (!record) return send({}, 404)
      if (action === 'timeline') return flags.noTimeline ? send({}, 404) : list([])
      if (action === 'comments') {
        const rows = store.comments.get(id)
        if (method === 'GET') return list(rows)
        const comment = { id: ++seq, user: viewer, body: body.body, created_at: stamp(), updated_at: stamp() }
        rows.push(comment); record.comments = rows.length
        if (flags.loseCommentResponse) { flags.loseCommentResponse = false; req.socket.destroy(); return }
        return send(comment, 201)
      }
      if (action === 'assets') return send(record.assets)
      if (action === 'labels') {
        if (flags.failLabels) return send({}, 503)
        record.labels = store.labels.filter(l => body.labels.includes(l.id)); return send(record.labels)
      }
      if (method === 'GET') return send(record)
      if (body.content_version !== undefined && record.content_version !== body.content_version) return send({}, 409)
      if (creating) { store.issues.push(record); store.comments.set(record.number, []) }
      for (const key of ['title', 'body', 'state']) if (key in body) record[key] = body[key]
      if ('project' in body) record.project_id = body.project
      if ('milestone' in body) record.milestone = store.milestones.find(m => m.id === body.milestone) || null
      if ('labels' in body) record.labels = store.labels.filter(l => body.labels.includes(l.id))
      if ('assignees' in body) record.assignees = body.assignees.includes(viewer.login) ? [viewer] : []
      if ('due_date' in body) record.due_date = body.due_date
      if (body.unset_due_date) record.due_date = null
      record.content_version++; record.updated_at = stamp()
      return send(record, creating ? 201 : 200)
    } catch { return send({}, 500) }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  baseUrl = 'http://127.0.0.1:' + server.address().port
  for (const repo of repos) stores.set(repo.full_name, { issues: [makeIssue(repo, 1, repo.name + ' 初始事项')], comments: new Map([[1, []]]), projects: [], milestones: [], labels: [] })
  return { baseUrl, user, password, repos, stores, flags, close() { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) } }
}
