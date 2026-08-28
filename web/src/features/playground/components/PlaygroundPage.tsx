import { Link } from '@tanstack/react-router'
import { memo, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, KeyboardEvent } from 'react'
import { ArrowRightIcon, CheckCircleIcon, FileTextIcon, SparkleIcon, WarningIcon, XCircleIcon } from '@phosphor-icons/react'
import { motion } from 'framer-motion'
import type { SourceChunk } from '@/types/agent'
import { askQuestion, hasIngestedSources, ingestFile } from '@/features/playground/api/playground'
import { readSSELines } from '@/lib/sse'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ChunkCard } from '@/components/chunks/ChunkCard'
import { sourceLabel } from '@/lib/sourceLabel'

type UploadState = { kind: 'idle' } | { kind: 'loading'; filename: string } | { kind: 'success'; filename: string; chunks: number; skipped?: boolean; duplicateOf?: string } | { kind: 'error'; message: string }
type ChatMessage = { id: number; role: 'ai' | 'user'; text: string; sources?: SourceChunk[]; status?: 'error' | 'streaming' }

export function PlaygroundPage() {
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
  useEffect(() => { void hasIngestedSources().then(setHasDocs).catch(() => {}) }, [])
  useEffect(() => { if (messagesElement.current) messagesElement.current.scrollTop = messagesElement.current.scrollHeight }, [messages])

  async function upload(file: File) {
    const extension = file.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? ''
    if (!['.pdf', '.docx', '.md', '.markdown', '.txt'].includes(extension)) {
      setUploadState({ kind: 'error', message: '仅支持 .pdf / .docx / .md / .markdown / .txt 文件' })
      return
    }
    setUploadState({ kind: 'loading', filename: file.name })
    try {
      const { chunks, skipped, duplicateOf } = await ingestFile(file)
      setHasDocs(true); setUploadState({ kind: 'success', filename: file.name, chunks, skipped, duplicateOf })
    } catch (error) { setUploadState({ kind: 'error', message: error instanceof Error ? error.message : String(error) }) }
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = '' }
  function dropFile(event: DragEvent<HTMLDivElement>) { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files?.[0]; if (file) void upload(file) }
  function updateMessage(id: number, update: Partial<ChatMessage>) { setMessages(current => current.map(message => message.id === id ? { ...message, ...update } : message)) }

  async function ask(raw: string) {
    const trimmed = raw.trim(); if (!trimmed || busy) return
    const history = messages
      .filter((message) => message.status !== 'streaming' && message.status !== 'error' && message.text.trim())
      .map((message) => ({ role: message.role === 'user' ? 'user' as const : 'assistant' as const, content: message.text }))
    const userId = nextId.current++; const assistantId = nextId.current++
    setBusy(true); setQuestion(''); setMessages(current => [...current, { id: userId, role: 'user', text: trimmed }, { id: assistantId, role: 'ai', text: '', status: 'streaming' }])
    let answer = ''
    // 逐 token 的 delta 不逐条 setState（那是 O(消息数 × token 数) 的整表重渲染），
    // 而是攒进 answer、按帧合并成一次更新——观感上依旧是逐字打出来，但重渲染次数降到帧率级别。
    let frame = 0
    const flushAnswer = () => { frame = 0; updateMessage(assistantId, { text: answer }) }
    const scheduleFlush = () => { if (!frame) frame = requestAnimationFrame(flushAnswer) }
    try {
      const response = await askQuestion(trimmed, history)
      let sources: SourceChunk[] = []
      let completed = false
      for await (const sseLine of readSSELines(response)) {
        let data: { content?: string; message?: string; sources?: SourceChunk[]; type?: string }
        try { data = JSON.parse(sseLine) } catch { continue }
        if (data.type === 'delta') { answer += data.content ?? ''; scheduleFlush() }
        else if (data.type === 'sources') sources = data.sources ?? []
        else if (data.type === 'error') throw new Error(data.message || '回答生成失败')
        else if (data.type === 'done') completed = true
      }
      if (!completed) throw new Error('连接意外中断，本轮回答可能不完整')
      if (frame) cancelAnimationFrame(frame)
      updateMessage(assistantId, { sources, status: undefined, text: answer.trim() ? answer : '（未生成回答）' })
    } catch (error) {
      if (frame) cancelAnimationFrame(frame)
      updateMessage(assistantId, { status: 'error', text: `出错了：${error instanceof Error ? error.message : String(error)}` })
    }
    finally { setBusy(false) }
  }

  function onQuestionKeyDown(event: KeyboardEvent<HTMLInputElement>) { if (event.key === 'Enter' && !busy) void ask(question) }

  return (
    <main className="ed-canvas min-h-screen text-ed-text antialiased">
      <div className="mx-auto max-w-[760px] px-5 pb-12 pt-6">
        <header className="flex items-center gap-3 py-2 pb-5">
          <div className="grid h-9 w-9 flex-none place-items-center rounded-lg bg-[image:var(--ed-grad)] text-lg font-bold text-white shadow-[0_4px_14px_rgba(109,91,252,0.35)]">R</div>
          <div>
            <h1 className="m-0 text-xl font-bold text-ed-text-strong">RAG Playground</h1>
            <p className="m-0 text-[13px] text-ed-text-secondary">上传文档 → 自动入库，然后直接提问</p>
          </div>
          <Button variant="outline" asChild className="group ml-auto h-9 gap-1.5 border-ed-primary px-3.5 text-[13px] text-ed-primary transition-colors hover:bg-ed-primary hover:text-white">
            <Link to="/projects" reloadDocument>
              <SparkleIcon className="size-4" />
              Agent Editor
              <ArrowRightIcon className="size-4 transition-transform duration-200 ease-out group-hover:translate-x-0.5" />
            </Link>
          </Button>
        </header>

        <div
          className={`group cursor-pointer rounded-lg border-2 border-dashed bg-ed-panel px-6 py-10 text-center transition-all duration-200 ease-out ${
            dragging ? 'scale-[1.01] border-ed-primary bg-ed-primary-tint shadow-[0_8px_24px_rgba(91,84,214,0.12)]' : 'border-ed-border-strong hover:border-ed-primary/60 hover:bg-ed-primary-tint/40'
          }`}
          onClick={() => fileInput.current?.click()}
          onDragEnter={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={(event) => { event.preventDefault(); if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
          onDragOver={(event) => event.preventDefault()}
          onDrop={dropFile}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') fileInput.current?.click() }}
        >
          <FileTextIcon className="mx-auto mb-3 size-9 text-ed-text-faint transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-hover:text-ed-primary" />
          <div className="text-[15px] font-semibold text-ed-text">点击或拖拽文档到此处</div>
          <div className="mt-1 text-[13px] text-ed-text-secondary">支持 PDF / DOCX / MD / TXT，单个文件 ≤ 50MB</div>
        </div>
        <input ref={fileInput} type="file" accept=".pdf,.docx,.md,.markdown,.txt" hidden onChange={chooseFile} />
        <UploadStatus state={uploadState} />

        <section className="mt-5 flex flex-col overflow-hidden rounded-lg border border-ed-border bg-ed-panel">
          <div className="flex items-center gap-2 border-b border-ed-border px-[18px] py-3.5 text-sm font-semibold">
            <span className={`h-2 w-2 flex-none rounded-full ${hasDocs ? 'bg-ed-success' : 'bg-ed-text-faint'}`} />
            基于已入库文档问答
          </div>
          <div className="flex min-h-[200px] max-h-[52vh] flex-col gap-3.5 overflow-y-auto p-[18px]" ref={messagesElement} aria-live="polite">
            {messages.length === 0
              ? <div className="m-auto text-[13px] text-ed-text-secondary">上传文档后，在下方输入问题开始对话</div>
              : messages.map(message => <Message key={message.id} message={message} />)}
          </div>
          <div className="flex gap-2.5 border-t border-ed-border px-[18px] py-3.5">
            <Input
              className="h-10 min-w-0 flex-1 px-3.5 text-sm"
              value={question}
              onChange={event => setQuestion(event.target.value)}
              onKeyDown={onQuestionKeyDown}
              placeholder="输入你的问题…"
              autoComplete="off"
            />
            <Button
              className="h-10 px-5 text-sm"
              disabled={!hasDocs || busy || !question.trim()}
              onClick={() => void ask(question)}
            >
              {busy ? '回答中…' : '发送'}
            </Button>
          </div>
        </section>
      </div>
    </main>
  )
}

function UploadStatus({ state }: { state: UploadState }) {
  if (state.kind === 'idle') return null
  if (state.kind === 'loading') {
    return (
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-ed-primary-tint px-3.5 py-2.5 text-[13px] text-ed-primary" role="status">
        <span className="h-4 w-4 flex-none animate-spin rounded-full border-2 border-current border-t-transparent" />
        正在解析并入库「{state.filename}」…（含向量化，可能需要一些时间）
      </div>
    )
  }
  if (state.kind === 'success') {
    return (
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-ed-success-bg px-3.5 py-2.5 text-[13px] text-ed-success" role="status">
        <CheckCircleIcon className="size-4 flex-none" />
        {state.skipped
          ? state.duplicateOf && state.duplicateOf !== state.filename
            ? `「${state.filename}」与已入库的「${state.duplicateOf}」内容相同，已跳过`
            : `「${state.filename}」内容未变化，已跳过重复入库`
          : `已入库「${state.filename}」，共 ${state.chunks} 个分块`}
      </div>
    )
  }
  return (
    <div className="mt-3 flex items-center gap-2 rounded-lg bg-ed-danger-bg px-3.5 py-2.5 text-[13px] text-ed-danger" role="alert">
      <XCircleIcon className="size-4 flex-none" />
      入库失败：{state.message}
    </div>
  )
}

const Message = memo(function Message({ message }: { message: ChatMessage }) {
  const isUser = message.role === 'user'
  return (
    <motion.article
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 100, damping: 20 }}
      className={`flex max-w-[86%] flex-col ${isUser ? 'ml-auto items-end self-end' : 'self-start'}`}>
      <div className="mb-1 text-[11px] text-ed-text-secondary">{isUser ? '你' : '助手'}</div>
      <div
        className={`flex items-start gap-1.5 whitespace-pre-wrap break-words rounded-lg px-3.5 py-2.5 text-sm ${
          isUser
            ? 'rounded-br-[4px] bg-ed-primary text-white'
            : `rounded-bl-[4px] border border-ed-border bg-ed-panel-sunk text-ed-text ${
                message.status === 'streaming' ? "after:ml-0.5 after:animate-pulse after:text-ed-primary after:content-['▋']" : ''
              } ${message.status === 'error' ? 'text-ed-danger' : ''}`
        }`}
      >
        {message.status === 'error' ? <WarningIcon className="mt-0.5 size-3.5 flex-none" /> : null}
        {message.text}
      </div>
      {message.sources?.length ? <Sources sources={message.sources} /> : null}
    </motion.article>
  )
})

function Sources({ sources }: { sources: SourceChunk[] }) {
  return (
    <details className="mt-2 w-full text-xs text-ed-text-secondary">
      <summary className="cursor-pointer select-none font-semibold text-ed-text-secondary">参考来源（{sources.length}）</summary>
      <div className="mt-2 flex flex-col gap-2">
        {sources.map((source, index) => {
          const metric = typeof source.score === 'number'
            ? `得分 ${source.score.toFixed(4)}`
            : `距离 ${typeof source.distance === 'number' ? source.distance.toFixed(4) : (source.distance ?? '-')}`
          return (
            <ChunkCard
              key={`${source.docId}-${source.chunkIndex}-${index}`}
              title={`[${index + 1}] 块 ${source.chunkIndex ?? '-'}`}
              text={source.text}
              source={{ filename: sourceLabel(source) }}
              meta={<span className="whitespace-nowrap text-[11px] tabular-nums text-ed-text-faint">{metric}</span>}
            />
          )
        })}
      </div>
    </details>
  )
}
