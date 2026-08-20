import { createFileRoute } from '@tanstack/react-router';
import { EditorPage } from '@/features/editor/components/EditorPage';

export const Route = createFileRoute('/editor/$projectId')({ component: EditorPage });
