import { createFileRoute, Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, KeyboardEvent } from 'react'
import '../playground.css'

type UploadState = { kind: 'idle' } | { kind: 'loading'; filename: string } | { kind: 'success'; filename: string; chunks: number } | { kind: 'error'; message: string }
type Source = { chunkIndex?: number; distance?: number; score?: number; source?: string; text?: string }
type ChatMessage = { id: number; role: 'ai' | 'user'; text: string; sources?: Source[]; status?: 'error' | 'streaming' }

export const Route = createFileRoute('/')({ component: PlaygroundPage })

function PlaygroundPage() {
  const [uploadState, setUploadState] = useState<UploadState>({ kind: 'idle' })
  const [hasDocs, setHasDocs] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const messagesElement = useRef<HTMLDivElement>(null)
  const nextId = useRef(1)

  useEffect(() => { document.title = 'RAG Playground' }, [])
  useEffect(() => { if (messagesElement.current) messagesElement.current.scrollTop = messagesElement.current.scrollHeight }, [messages])

  async function upload(file: File) {
    if (!file.name.toLowerCase().endsWith('.pdf')) { setUploadState({ kind: 'error', message: '仅支持 .pdf 文件' }); return }
    setUploadState({ kind: 'loading', filename: file.name })
    const form = new FormData(); form.append('file', file)
    try {
      const response = await fetch('/ingest', { method: 'POST', body: form })
      const data = (await response.json().catch(() => ({}))) as { chunks?: number; error?: string }
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`)
      setHasDocs(true); setUploadState({ kind: 'success', filename: file.name, chunks: data.chunks ?? 0 })
    } catch (error) { setUploadState({ kind: 'error', message: error instanceof Error ? error.message : String(error) }) }
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = '' }
  function dropFile(event: DragEvent<HTMLDivElement>) { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files?.[0]; if (file) void upload(file) }
  function updateMessage(id: number, update: Partial<ChatMessage>) { setMessages(current => current.map(message => message.id === id ? { ...message, ...update } : message)) }

  async function ask(raw: string) {
    const trimmed = raw.trim(); if (!trimmed || busy) return
    const userId = nextId.current++; const assistantId = nextId.current++
    setBusy(true); setQuestion(''); setMessages(current => [...current, { id: userId, role: 'user', text: trimmed }, { id: assistantId, role: 'ai', text: '', status: 'streaming' }])
    try {
      const response = await fetch('/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: trimmed }) })
      if (!response.ok) { const data = (await response.json().catch(() => ({}))) as { error?: string }; throw new Error(data.error || `HTTP ${response.status}`) }
      if (!response.body) throw new Error('浏览器未提供流式响应体')
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let answer = ''; let sources: Source[] = []
      const consume = (chunk: string) => {
        buffer += chunk; const events = buffer.split('\n\n'); buffer = events.pop() ?? ''
        for (const event of events) for (const line of event.split('\n')) {
          if (!line.startsWith('data:')) continue; const rawData = line.slice(5).trim(); if (!rawData) continue
          let data: { content?: string; message?: string; sources?: Source[]; type?: string }; try { data = JSON.parse(rawData) } catch { continue }
          if (data.type === 'delta') { answer += data.content ?? ''; updateMessage(assistantId, { text: answer }) }
          else if (data.type === 'sources') sources = data.sources ?? []
          else if (data.type === 'error') throw new Error(data.message || '回答生成失败')
        }
      }
      while (true) { const { done, value } = await reader.read(); if (done) break; consume(decoder.decode(value, { stream: true })) }
      consume(decoder.decode()); updateMessage(assistantId, { sources, status: undefined, text: answer.trim() ? answer : '（未生成回答）' })
    } catch (error) { updateMessage(assistantId, { status: 'error', text: `⚠️ 出错了：${error instanceof Error ? error.message : String(error)}` }) }
    finally { setBusy(false) }
  }

  function onQuestionKeyDown(event: KeyboardEvent<HTMLInputElement>) { if (event.key === 'Enter' && !busy) void ask(question) }

  return <main className="playground-page"><div className="playground-container">
    <header className="playground-header"><div className="playground-logo">R</div><div><h1>RAG Playground</h1><p>上传 PDF → 自动入库，然后直接提问</p></div><Link className="playground-nav-link" to="/editor" reloadDocument>✨ Agent Editor →</Link></header>
    <div className={`playground-dropzone${dragging ? ' dragover' : ''}`} onClick={() => fileInput.current?.click()} onDragEnter={(event) => { event.preventDefault(); setDragging(true) }} onDragLeave={(event) => { event.preventDefault(); if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }} onDragOver={(event) => event.preventDefault()} onDrop={dropFile} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') fileInput.current?.click() }}><div className="playground-dropzone-icon">📄</div><div className="playground-dropzone-title">点击或拖拽 PDF 到此处</div><div className="playground-dropzone-hint">支持含文字层的 PDF，单个文件 ≤ 50MB</div></div>
    <input ref={fileInput} type="file" accept=".pdf" hidden onChange={chooseFile} /><UploadStatus state={uploadState} />
    <section className="playground-chat"><div className="playground-chat-head"><span className={`playground-status-dot${hasDocs ? ' ready' : ''}`} />基于已入库文档问答</div><div className="playground-messages" ref={messagesElement} aria-live="polite">{messages.length === 0 ? <div className="playground-empty">上传文档后，在下方输入问题开始对话</div> : messages.map(message => <Message key={message.id} message={message} />)}</div><div className="playground-composer"><input value={question} onChange={event => setQuestion(event.target.value)} onKeyDown={onQuestionKeyDown} placeholder="输入你的问题…" autoComplete="off" /><button disabled={!hasDocs || busy || !question.trim()} onClick={() => void ask(question)}>{busy ? '回答中…' : '发送'}</button></div></section>
  </div></main>
}

function UploadStatus({ state }: { state: UploadState }) {
  if (state.kind === 'idle') return null
  if (state.kind === 'loading') return <div className="playground-upload-status loading" role="status"><span className="playground-spinner" />正在解析并入库「{state.filename}」…（含向量化，可能需要一些时间）</div>
  if (state.kind === 'success') return <div className="playground-upload-status success" role="status">✓ 已入库「{state.filename}」，共 {state.chunks} 个分块</div>
  return <div className="playground-upload-status error" role="alert">✗ 入库失败：{state.message}</div>
}

function Message({ message }: { message: ChatMessage }) { return <article className={`playground-message ${message.role}`}><div className="playground-role">{message.role === 'user' ? '你' : '助手'}</div><div className={`playground-bubble${message.status === 'streaming' ? ' typing' : ''}${message.status === 'error' ? ' error' : ''}`}>{message.text}</div>{message.sources?.length ? <Sources sources={message.sources} /> : null}</article> }
function Sources({ sources }: { sources: Source[] }) { return <details className="playground-sources"><summary>参考来源（{sources.length}）</summary>{sources.map((source, index) => { const metric = typeof source.score === 'number' ? `得分 ${source.score.toFixed(4)}` : `距离 ${typeof source.distance === 'number' ? source.distance.toFixed(4) : (source.distance ?? '-')}`; return <div className="playground-source" key={`${source.source}-${source.chunkIndex}-${index}`}><div className="playground-source-meta">[{index + 1}] {source.source ?? ''} · 块 {source.chunkIndex ?? '-'} · {metric}</div><div>{String(source.text ?? '').slice(0, 120)}…</div></div> })}</details> }
