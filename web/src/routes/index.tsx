import { createFileRoute } from '@tanstack/react-router'
import { PlaygroundPage } from '@/features/playground/components/PlaygroundPage'

export const Route = createFileRoute('/')({ component: PlaygroundPage })
