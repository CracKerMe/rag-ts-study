import { Link } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import {
  ArrowRightIcon,
  CaretDownIcon,
  DesktopIcon,
  MoonIcon,
  SparkleIcon,
  SunIcon,
  TrashSimpleIcon,
} from '@phosphor-icons/react'
import { KnowledgePanel } from '@/features/playground/components/KnowledgePanel'
import { ChatPanel } from '@/features/playground/components/ChatPanel'
import { TrajectoryPanel, turnsOf } from '@/features/playground/components/TrajectoryPanel'
import { RetrievalSettingsButton, RetrievalSettingsDialog } from '@/features/playground/components/RetrievalSettings'
import { usePlaygroundSources } from '@/features/playground/hooks/usePlaygroundSources'
import { usePlaygroundChat } from '@/features/playground/hooks/usePlaygroundChat'
import { fetchSourceChunks } from '@/features/playground/api/playground'
import { loadRetrieval, loadTrajectorySession, saveRetrieval, type RetrievalSettings } from '@/features/playground/storage'
import { SourcePreviewModal } from '@/features/sources/components/SourcePreviewModal'
import { ToastHost } from '@/components/overlays/ToastHost'
import { ConfirmHost, confirmDialog } from '@/components/overlays/ConfirmHost'
import { useTheme } from '@/hooks/useTheme'
import { Button } from '@/components/ui/button'
import '@/app/styles/playground.css'

const THEME_ICON = { system: DesktopIcon, light: SunIcon, dark: MoonIcon }
const THEME_LABEL = { system: '跟随系统', light: '浅色', dark: '深色' }

export function PlaygroundPage() {
  const library = usePlaygroundSources()
  const chat = usePlaygroundChat()
  const { theme, cycle } = useTheme()
  const [retrieval, setRetrieval] = useState<RetrievalSettings>(() => loadRetrieval())
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [preview, setPreview] = useState<{ docId: string; filename: string } | null>(null)
  // 窄屏下左栏折叠起来，把首屏让给对话；宽屏（lg 起）由 CSS 常驻显示，这个状态不参与
  const [libraryOpen, setLibraryOpen] = useState(false)

  useEffect(() => { document.title = 'RAG Playground' }, [])
  useEffect(() => saveRetrieval(retrieval), [retrieval])

  const ThemeIcon = THEME_ICON[theme]
  const askContext = { docIds: library.askDocIds, retrieval }

  // 轨迹侧栏在第一次提问后才出现：没有对话时它只会是一块空面板，白占掉三分之一屏宽
  const turns = useMemo(() => turnsOf(chat.messages, chat.live), [chat.messages, chat.live])
  const showTrajectory = turns.length > 0

  async function clearChat() {
    if (chat.messages.length === 0) return
    const ok = await confirmDialog({ title: '清空对话', body: '当前会话的全部问答与来源都会被清除，无法恢复。', okLabel: '清空', danger: true })
    if (ok) chat.clear()
  }

  return (
    <main className="ed-canvas min-h-screen text-ed-text antialiased">
      <div className={`mx-auto px-5 pb-12 pt-6 transition-[max-width] duration-300 ${showTrajectory ? 'max-w-[1560px]' : 'max-w-[1200px]'}`}>
        <header className="flex flex-wrap items-center gap-3 py-2 pb-5">
          <div className="grid h-9 w-9 flex-none place-items-center rounded-lg bg-[image:var(--ed-grad)] text-lg font-bold text-white shadow-[0_4px_14px_rgba(109,91,252,0.35)]">R</div>
          <div className="mr-auto">
            <h1 className="m-0 text-xl font-bold text-ed-text-strong">RAG Playground</h1>
            <p className="m-0 text-[13px] text-ed-text-secondary">上传文档 → 自动入库，然后直接提问</p>
          </div>

          <RetrievalSettingsButton settings={retrieval} onOpen={() => setSettingsOpen(true)} />
          <Button
            variant="ghost"
            size="icon-lg"
            onClick={() => void clearChat()}
            disabled={chat.messages.length === 0}
            title="清空对话"
            aria-label="清空对话"
          >
            <TrashSimpleIcon className="size-4" />
          </Button>
          <Button variant="ghost" size="icon-lg" onClick={cycle} title={`主题：${THEME_LABEL[theme]}`} aria-label={`主题：${THEME_LABEL[theme]}`}>
            <ThemeIcon className="size-4" />
          </Button>
          <Button variant="outline" size="lg" asChild className="group gap-1.5 border-ed-primary px-3.5 text-[13px] text-ed-primary transition-colors hover:bg-ed-primary hover:text-white">
            <Link to="/projects" reloadDocument>
              <SparkleIcon className="size-4" />
              Agent Editor
              <ArrowRightIcon className="size-4 transition-transform duration-200 ease-out group-hover:translate-x-0.5" />
            </Link>
          </Button>
        </header>

        <div
          className={`grid grid-cols-1 gap-4 lg:items-start ${
            showTrajectory ? 'lg:grid-cols-[300px_minmax(0,1fr)_360px]' : 'lg:grid-cols-[320px_minmax(0,1fr)]'
          }`}
        >
          <div className="lg:contents">
            <button
              type="button"
              onClick={() => setLibraryOpen((open) => !open)}
              aria-expanded={libraryOpen}
              className="flex w-full items-center gap-2 rounded-lg border border-ed-border bg-ed-panel px-3.5 py-2.5 text-[13px] font-semibold text-ed-text lg:hidden"
            >
              知识库
              <span className="font-normal tabular-nums text-ed-text-faint">
                {library.enabledDocIds.length}/{library.sources.length} 启用
              </span>
              <CaretDownIcon className={`ml-auto size-4 transition-transform duration-200 ${libraryOpen ? 'rotate-180' : ''}`} />
            </button>
            <div className={`${libraryOpen ? 'block' : 'hidden'} lg:block`}>
              <KnowledgePanel
                sources={library.sources}
                loading={library.loading}
                queue={library.queue}
                disabledSet={library.disabledSet}
                onUpload={library.upload}
                onRetry={library.retry}
                onDismiss={library.dismiss}
                onToggle={library.toggle}
                onToggleAll={library.toggleAll}
                onDelete={(docId) => void library.remove(docId)}
                onPreview={setPreview}
              />
            </div>
          </div>

          <ChatPanel
            messages={chat.messages}
            busy={chat.busy}
            sources={library.sources}
            enabledCount={library.enabledDocIds.length}
            onAsk={(question) => chat.ask(question, askContext)}
            onStop={chat.stop}
            onRegenerate={(id) => chat.regenerate(id, askContext)}
            onPreview={setPreview}
          />

          {showTrajectory ? <TrajectoryPanel turns={turns} sessionId={loadTrajectorySession()} /> : null}
        </div>
      </div>

      <RetrievalSettingsDialog open={settingsOpen} settings={retrieval} onChange={setRetrieval} onClose={() => setSettingsOpen(false)} />
      <SourcePreviewModal source={preview} projectId="" onClose={() => setPreview(null)} fetchChunks={fetchSourceChunks} />
      <ToastHost />
      <ConfirmHost />
    </main>
  )
}
